import { Button } from '@nibleaf/design-system/components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@nibleaf/design-system/components/ui/sheet';
import { cn } from '@nibleaf/design-system/lib/utils';
import { siteChatT } from '@nibleaf/i18n/site-chat';
import { analyticsConsentPolicy } from '@nibleaf/shared/analytics-consent';
import { randomUUID } from '@nibleaf/shared/uuid';
import {
  AI_CHAT_EVENT,
  type AiChatClientEvent,
  type AiChatErrorCode,
  type AiChatFinalEvent,
  type AiChatPolicy,
  aiChatErrorEventSchema,
  aiChatFinalEventSchema,
  aiChatFollowUpsEventSchema,
  aiChatStatusEventSchema,
  siteChatBody,
} from '@nibleaf/validators';
import { useChat } from '@tanstack/ai-react';
import { SquarePen, X } from 'lucide-react';
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { chatSiteFn } from '@/functions/site-chat';
import { readSiteConsent, subscribeSiteConsent } from '@/lib/site-consent';
import { api } from '@/services/api';
import { Composer } from './composer';
import { createChatEventQueue } from './events';
import { buildHistory, deriveConsent, errorKey, questionRetention } from './helpers';
import { ChatMessage, type TurnScope } from './message';
import { fetchChatPolicy } from './policy';
import type { ChatOpenRequest, ChatOptions } from './provider';
import { readerSession } from './session';
import { useChatViewport } from './use-chat-viewport';
import { useDockedChat } from './use-docked';

function Typing({ label, phase }: { label: string; phase: string }) {
  return (
    <div role="status" aria-label={label} className="flex items-center gap-3 rounded-xl border p-4 text-muted-foreground text-sm">
      <span aria-hidden className="flex gap-1">
        {[0, 1, 2].map((dot) => (
          <span
            key={dot}
            className="size-1.5 animate-bounce rounded-full bg-current motion-reduce:animate-none"
            style={{ animationDelay: `${dot * 150}ms` }}
          />
        ))}
      </span>
      <span aria-hidden>{phase}</span>
    </div>
  );
}

export default function Panel(
  options: ChatOptions & {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    request?: ChatOpenRequest & { id: number };
    requiresConsent: boolean;
  },
) {
  const t = siteChatT(options.lang);
  const viewport = useChatViewport(options.open);
  // Wide screens dock the panel beside the article (PUB-003); the reader chrome
  // makes room for it while it is open (styles.css, html[data-chat-docked]).
  const docked = useDockedChat();
  useEffect(() => {
    if (!docked || !options.open) return;
    const root = document.documentElement;
    root.setAttribute('data-chat-docked', '');
    return () => root.removeAttribute('data-chat-docked');
  }, [docked, options.open]);
  const [conversationId, setConversationId] = useState(() => randomUUID());
  const [finals, setFinals] = useState<Record<string, AiChatFinalEvent>>({});
  const [followUps, setFollowUps] = useState<Record<string, string[]>>({});
  const [phase, setPhase] = useState<'searching' | 'writing' | 'checking'>('searching');
  const [code, setCode] = useState<AiChatErrorCode | 'offline'>();
  const [announcement, setAnnouncement] = useState('');
  // The starters and the first send must use the new request before the deferred hand-off runs.
  const [removedPageFor, setRemovedPageFor] = useState<number>();
  const page = options.request?.id === removedPageFor ? undefined : options.request?.page;
  const [lastQuestion, setLastQuestion] = useState('');
  // Questions the reader stopped before a checked answer arrived (user message ids).
  const [stopped, setStopped] = useState<string[]>([]);
  const questions = useRef<Record<string, string>>({});
  // The version each question was asked in, and each answered turn's scope, so its
  // links keep pointing at what it cited after the reader switches language or version.
  const askedVersion = useRef<string | undefined>(undefined);
  const turnScopes = useRef<Record<string, TurnScope>>({});
  const pendingQuestion = useRef('');
  const lastRequest = useRef<number | undefined>(undefined);
  const end = useRef<HTMLDivElement>(null);
  // The live capture policy (see fetchChatPolicy). Until it arrives the panel
  // shows what the site shell said, and the first question waits for it.
  const [policy, setPolicy] = useState<AiChatPolicy>();
  const policyRef = useRef<AiChatPolicy | undefined>(undefined);
  const policyRequest = useRef<Promise<AiChatPolicy | undefined> | undefined>(undefined);
  const refreshPolicy = () => {
    const request = fetchChatPolicy(options.projectId, options.lang, options.version).then(
      (current) => {
        policyRef.current = current;
        setPolicy(current);
        return current;
      },
      () => undefined,
    );
    policyRequest.current = request;
    void request.finally(() => {
      if (policyRequest.current === request) policyRequest.current = undefined;
    });
    return request;
  };
  const refreshOnOpen = useEffectEvent(() => void refreshPolicy());
  // Fetched again each time the panel opens (a page left open for a while may
  // show terms that changed since), and for another site, language or version.
  // biome-ignore lint/correctness/useExhaustiveDependencies: refetch when the panel opens or its site, language or version changes.
  useEffect(() => {
    if (options.open) refreshOnOpen();
  }, [options.open, options.projectId, options.lang, options.version]);
  // The reader's consent choice, kept current when they change it in the banner
  // or in another tab, so what the panel says about keeping questions follows it.
  const storedConsent = useSyncExternalStore(
    useCallback((onChange: () => void) => subscribeSiteConsent(options.projectId, onChange), [options.projectId]),
    () => readSiteConsent(options.projectId),
    () => 'pending' as const,
  );
  /** The reader's consent under a capture policy (the shell's config before the
   * live policy arrives), by the server's own rule. */
  const consentUnder = (current: AiChatPolicy | undefined, stored = readSiteConsent(options.projectId)) => {
    const rule = current?.consent;
    if (rule ? rule === 'blocked' : analyticsConsentPolicy(options.config) === 'blocked') return 'denied' as const;
    return deriveConsent(rule ? rule !== 'not_required' : options.requiresConsent, stored);
  };
  const consent = () => consentUnder(policyRef.current);
  /** The days the panel tells this reader their questions are kept, or null. */
  const retentionUnder = (current: AiChatPolicy | undefined, stored?: ReturnType<typeof readSiteConsent>) =>
    questionRetention(current ? current.questionRetentionDays : (options.questionRetentionDays ?? null), consentUnder(current, stored));
  // Content-free interaction events, batched and flushed when the reader leaves.
  const events = useMemo(
    () =>
      createChatEventQueue((body) =>
        api.public.sites[':id'].chat.events.$post({ param: { id: options.projectId }, json: body }, { init: { keepalive: true } }),
      ),
    [options.projectId],
  );
  const track = (event: AiChatClientEvent) => {
    const consentState = consent();
    const sessionId = readerSession(options.projectId, consentState);
    events.track(event, { consent: consentState, ...(sessionId ? { sessionId } : {}), ...(options.lang ? { lang: options.lang } : {}) });
  };
  useEffect(() => () => events.flush(), [events]);
  useEffect(() => {
    if (!options.open) events.flush();
  }, [options.open, events]);
  const chat = useChat({
    threadId: conversationId,
    fetcher: ({ data }, { signal }) => chatSiteFn({ data: { projectId: options.projectId, ...siteChatBody.parse(data) }, signal }),
    onCustomEvent: (name, value) => {
      if (name === AI_CHAT_EVENT.status) {
        const result = aiChatStatusEventSchema.safeParse(value);
        if (result.success) setPhase(result.data.phase);
      }
      if (name === AI_CHAT_EVENT.error) {
        const result = aiChatErrorEventSchema.safeParse(value);
        if (result.success) {
          setCode(result.data.code);
          setAnnouncement(t(errorKey(result.data.code)));
          // The terms changed since this panel loaded them: show the new ones.
          // The reader decides whether to send again; nothing is resent for them.
          if (result.data.code === 'policy_changed') void refreshPolicy();
        }
      }
      if (name === AI_CHAT_EVENT.final) {
        const result = aiChatFinalEventSchema.safeParse(value);
        if (result.success && result.data.conversationId === conversationId) {
          questions.current[result.data.turnId] = pendingQuestion.current;
          turnScopes.current[result.data.turnId] = { lang: result.data.language, version: askedVersion.current };
          setFinals((previous) => ({ ...previous, [result.data.turnId]: result.data }));
          setAnnouncement(t(result.data.status === 'answered' ? 'aiReady' : 'aiNoAnswer'));
        }
      }
      if (name === AI_CHAT_EVENT.followUps) {
        const result = aiChatFollowUpsEventSchema.safeParse(value);
        if (result.success) {
          setFollowUps((previous) => ({ ...previous, [result.data.turnId]: result.data.questions }));
          // They arrive after the answer: tell screen readers they are there.
          if (result.data.questions.length) setAnnouncement(t('aiSuggestionsAdded'));
        }
      }
    },
  });
  // The checked answer ends the wait: a run still bringing its suggestions is not
  // answering, so the reader can read, stop nothing, and ask the next question.
  const latest = chat.messages.at(-1);
  const answering = chat.isLoading && !(latest && latest.role !== 'user' && finals[latest.id]);
  // Follow new content only while the reader is at the bottom: someone who
  // scrolled up to read is never pulled away by later text or suggestions.
  const pinned = useRef(true);
  // A question waiting for the live policy, so a second click doesn't send twice.
  const preparing = useRef(false);
  const refuse = (reason: 'offline' | 'unavailable' | 'policy_changed') => {
    setCode(reason);
    setAnnouncement(t(errorKey(reason)));
    return false;
  };
  /** Sends a question; resolves false when it was not sent (offline, or the
   * terms on screen were out of date), so the composer keeps the reader's text. */
  const send = async (question: string): Promise<boolean> => {
    if (answering || preparing.current) return false;
    pinned.current = true;
    setLastQuestion(question);
    setCode(undefined);
    setAnnouncement('');
    setPhase('searching');
    if (!navigator.onLine) return refuse('offline');
    let terms = policyRef.current;
    if (!terms) {
      // Still showing the site shell's (possibly cached) terms: check them
      // against the live policy before the first question goes anywhere.
      const shown = retentionUnder(undefined);
      preparing.current = true;
      terms = await (policyRequest.current ?? refreshPolicy()).finally(() => {
        preparing.current = false;
      });
      if (!terms) return refuse('unavailable');
      if (retentionUnder(terms) !== shown) return refuse('policy_changed');
    }
    pendingQuestion.current = question;
    askedVersion.current = options.version;
    const consentState = consent();
    const sessionId = readerSession(options.projectId, consentState);
    void chat.sendMessage(question, {
      body: {
        conversationId,
        question,
        history: buildHistory(Object.values(finals).map((final) => ({ question: questions.current[final.turnId] ?? '', final }))),
        lang: options.lang,
        version: options.version,
        pagePath: page?.path,
        consent: consentState,
        sessionId,
        // The terms this reader was shown; the server refuses the turn if they changed.
        policyRevision: terms.revision,
      },
      // Suggestions still loading for the last answer give way to the new question.
      ...(chat.isLoading ? { whenBusy: 'interrupt' as const } : {}),
    });
    return true;
  };
  const sendRequest = useEffectEvent(send);
  const trackOpen = useEffectEvent((source: ChatOpenRequest['source']) => track({ name: 'chat_opened', source, conversationId }));
  useEffect(() => {
    const request = options.request;
    // A deep link only fills the field, so it may arrive mid-answer; a send waits.
    if (!request || request.id === lastRequest.current || (request.question && answering && request.source !== 'deep_link')) return;
    // A send issued in the panel's first commit (deep link, search hand-off) is
    // cancelled while the chat client finishes attaching. Wait one task, and
    // only mark the request consumed once it is actually sent.
    const timer = window.setTimeout(() => {
      lastRequest.current = request.id;
      trackOpen(request.source);
      if (!request.question) return;
      // A shared `?ask=` link only fills the field: the reader reads the
      // question and sends it themselves, so a crafted link (or a crawler)
      // can neither speak for them nor spend the site's AI budget.
      if (request.source === 'deep_link') prefillRequest(request.question);
      else void sendRequest(request.question);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [options.request, answering]);

  useEffect(() => {
    if (chat.error && !code) {
      setCode(navigator.onLine ? 'failed' : 'offline');
      setAnnouncement(t(navigator.onLine ? 'aiFailed' : 'aiOffline'));
    }
  }, [chat.error, code, t]);
  // Reopening the panel shows the latest exchange again, once its content is back.
  useEffect(() => {
    if (!options.open) return;
    pinned.current = true;
    const timer = window.setTimeout(() => end.current?.scrollIntoView({ block: 'nearest' }), 0);
    return () => window.clearTimeout(timer);
  }, [options.open]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll when message content, sources or suggestions change.
  useEffect(() => {
    if (pinned.current) end.current?.scrollIntoView({ block: 'nearest' });
  }, [chat.messages, finals, followUps]);
  const stop = () => {
    const asked = chat.messages.findLast((message) => message.role === 'user');
    if (asked) setStopped((ids) => [...ids, asked.id]);
    chat.stop();
    setAnnouncement(t('aiStopped'));
    track({ name: 'stop', conversationId });
  };
  /** Ask a question again. When it is the last exchange and never got a checked
   * answer (stopped or failed), that exchange is replaced rather than repeated. */
  const askAgain = (question: string) => {
    if (answering || !question) return;
    const lastUser = chat.messages.findLastIndex((message) => message.role === 'user');
    const asked = chat.messages[lastUser];
    const reply = chat.messages[lastUser + 1];
    if (asked && textOf(asked) === question && !(reply && finals[reply.id])) chat.setMessages(chat.messages.slice(0, lastUser));
    void send(question);
  };
  const reset = () => {
    if (chat.messages.length) track({ name: 'new_chat', conversationId });
    chat.stop();
    chat.clear();
    setFinals({});
    setFollowUps({});
    setStopped([]);
    questions.current = {};
    turnScopes.current = {};
    setCode(undefined);
    setAnnouncement('');
    setConversationId(randomUUID());
  };
  // What the reader is typing: kept here, so closing the panel does not lose it.
  const [typed, setTyped] = useState('');
  const field = useRef<HTMLTextAreaElement>(null);
  // The refused question goes to the new chat's field, to edit before sending:
  // the new chat starts without the earlier conversation it may refer to.
  const askInNewChat = (question: string) => {
    reset();
    if (!question) return;
    setTyped(question);
    field.current?.focus();
  };
  const prefillRequest = useEffectEvent((question: string) => {
    setTyped(question);
    // On a phone, focusing would open the keyboard over the question before
    // the reader has read it; they tap the field (or Send) when ready. Same
    // rule as the sheet's initial focus below.
    if (!window.matchMedia('(pointer: coarse), (max-width: 767px)').matches) field.current?.focus();
  });
  const starters = page
    ? [t('aiSummary'), t('aiSteps')]
    : [...(options.lang === options.defaultLanguage ? (options.config?.search?.aiStarterQuestions ?? []) : []), t('aiStart'), t('aiFind')].slice(
        0,
        4,
      );
  const phaseLabel = t(phase === 'searching' ? 'aiSearching' : phase === 'writing' ? 'aiWriting' : 'aiChecking');
  const textOf = (message: (typeof chat.messages)[number]) =>
    message.parts
      .filter((part) => part.type === 'text')
      .map((part) => part.content)
      .join('');
  const last = chat.messages.at(-1);
  const streaming = Boolean(last && last.role !== 'user' && textOf(last));
  const retainedDays = retentionUnder(policy, storedConsent);
  const latestAnswer = [...chat.messages].reverse().find((message) => message.role !== 'user' && finals[message.id]?.status === 'answered');
  return (
    // Docked, it is a non-modal column: no backdrop, no scroll lock, no focus
    // trap, and a click in the article doesn't close it. Escape and the close
    // button do. Narrower screens keep the modal sheet: there is no room beside.
    <Sheet open={options.open} onOpenChange={options.onOpenChange} modal={!docked} disablePointerDismissal={docked}>
      <SheetContent
        side={options.direction === 'rtl' ? 'left' : 'right'}
        style={docked ? undefined : viewport}
        overlay={!docked}
        showCloseButton={false}
        // Desktop readers can type straight away; on touch screens focus the
        // dialog itself so the keyboard does not cover the answer.
        initialFocus={(type) =>
          type === 'touch' || window.matchMedia('(max-width: 767px)').matches
            ? true
            : (document.querySelector<HTMLTextAreaElement>('[data-theme-surface="ai"] textarea') ?? true)
        }
        dir={options.direction}
        data-theme-surface="ai"
        data-docked={docked ? '' : undefined}
        className={cn(
          'h-[var(--chat-height,100dvh)]! top-[var(--chat-top,0px)]! bottom-auto! w-full! max-w-none! gap-0 overflow-hidden pt-[env(safe-area-inset-top)] motion-reduce:transition-none md:w-[440px]! md:max-w-[460px]!',
          // xl: so it outranks the md: width above; docked is only ever true from 80rem.
          docked && 'shadow-none xl:top-0! xl:h-dvh! xl:w-(--chat-dock-width)! xl:max-w-none!',
        )}
      >
        <header className="flex shrink-0 items-start gap-2 border-b p-4">
          <div className="min-w-0 flex-1">
            <SheetTitle>{t('aiTitle')}</SheetTitle>
            <SheetDescription>{t('aiSubtitle')}</SheetDescription>
          </div>
          {/* Icon buttons, named for assistive tech and titled for a pointer (PUB-021). */}
          <Button variant="ghost" size="icon-sm" className="pointer-coarse:size-11" onClick={reset} aria-label={t('aiNew')} title={t('aiNew')}>
            <SquarePen aria-hidden />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            className="pointer-coarse:size-11"
            onClick={() => options.onOpenChange(false)}
            aria-label={t('aiClose')}
            title={t('aiClose')}
          >
            <X aria-hidden />
          </Button>
        </header>
        {page && (
          <div className="flex items-center gap-2 border-b px-4 py-2">
            <span className="min-w-0 flex-1 truncate">
              {t('aiAbout')} <bdi>{page.title}</bdi>
            </span>
            <Button size="sm" variant="ghost" onClick={() => setRemovedPageFor(options.request?.id)}>
              {t('aiRemove')}
            </Button>
          </div>
        )}
        <div
          role="log"
          aria-live="off"
          aria-label={t('aiTitle')}
          className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-4"
          onScroll={(event) => {
            const log = event.currentTarget;
            pinned.current = log.scrollHeight - log.scrollTop - log.clientHeight < 96;
          }}
        >
          {chat.messages.length === 0 && (
            <div className="space-y-3 py-6">
              <p>{t('aiIntro')}</p>
              {starters.map((question) => (
                <Button key={question} variant="outline" className="w-full justify-start text-start" onClick={() => void send(question)}>
                  {question}
                </Button>
              ))}
            </div>
          )}
          {chat.messages.map((message, index) => {
            const text = textOf(message);
            const final = finals[message.id];
            const inFlight = chat.isLoading && message.id === last?.id;
            if (message.role === 'user') {
              const reply = chat.messages[index + 1];
              const pending = chat.isLoading && !reply && message.id === last?.id;
              // Stopped before a checked answer, even before any text arrived.
              const wasStopped = stopped.includes(message.id) && !(reply && finals[reply.id]) && !pending;
              return (
                <div key={message.id} className="space-y-4">
                  <div dir="auto" className="ms-8 whitespace-pre-wrap rounded-xl bg-primary/10 p-3">
                    {text}
                  </div>
                  {wasStopped && (
                    <div className="space-y-2 rounded-xl border border-dashed p-4 text-muted-foreground text-sm">
                      <p>{t('aiStopped')}</p>
                      <Button size="sm" variant="outline" disabled={answering} onClick={() => askAgain(text)}>
                        {t('aiRetry')}
                      </Button>
                    </div>
                  )}
                </div>
              );
            }
            if (!final && !inFlight) {
              // Ended without a checked answer: its unchecked text is never shown.
              // A stopped one is noted with its question; a refused run (quota,
              // limits) leaves an empty shell; the error box explains the latest failure.
              const asked = chat.messages[index - 1];
              if (!text || (asked && stopped.includes(asked.id)) || (code && message.id === last?.id)) return null;
              return (
                <p key={message.id} className="rounded-xl border border-dashed p-4 text-muted-foreground text-sm">
                  {t('aiFailed')}
                </p>
              );
            }
            // Before the first token the typing indicator stands in.
            if (!text && !final) return null;
            return (
              <ChatMessage
                key={message.id}
                text={text}
                final={final}
                options={options}
                busy={chat.isLoading && !final}
                scope={turnScopes.current[message.id]}
                consent={consent()}
                close={() => options.onOpenChange(false)}
                followUps={!answering && message.id === latestAnswer?.id ? followUps[message.id] : undefined}
                onFollowUp={(question, position) => {
                  track({ name: 'follow_up_clicked', conversationId, turnId: message.id, position });
                  void send(question);
                }}
                onSourceOpen={(source, position) => {
                  track({ name: 'citation_clicked', conversationId, turnId: message.id, citationId: source.id, position });
                  // Navigating away: send what is queued now.
                  events.flush();
                }}
                onCopy={() => track({ name: 'copy', conversationId, turnId: message.id })}
              />
            );
          })}
          {answering &&
            (streaming ? (
              <p aria-hidden className="text-muted-foreground text-sm">
                {phaseLabel}
              </p>
            ) : (
              <Typing label={t('aiTyping')} phase={phaseLabel} />
            ))}
          {code && (
            <div className="space-y-2 rounded-lg bg-muted p-3">
              <p>{t(errorKey(code))}</p>
              {code === 'conversation_limit' ? (
                <Button onClick={() => askInNewChat(lastQuestion)}>{t('aiNew')}</Button>
              ) : (
                !['quota_exhausted', 'budget_exhausted'].includes(code) && (
                  <Button disabled={answering} onClick={() => askAgain(lastQuestion)}>
                    {t('aiRetry')}
                  </Button>
                )
              )}
            </div>
          )}
          <div ref={end} />
        </div>
        <div aria-live="polite" className="sr-only">
          {announcement}
        </div>
        <footer className="shrink-0 space-y-2 border-t px-4 pt-3 pb-[calc(1rem+env(safe-area-inset-bottom))]">
          <Composer lang={options.lang} busy={answering} value={typed} setValue={setTyped} field={field} send={send} stop={stop} />
          <p className="text-muted-foreground text-xs">{t('aiCaution')}</p>
          {/* Said only when the server keeps question text and this reader's consent lets it. */}
          {retainedDays !== null && <p className="text-muted-foreground text-xs">{t('aiSaved', { count: retainedDays })}</p>}
        </footer>
      </SheetContent>
    </Sheet>
  );
}
