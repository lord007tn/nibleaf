import type { AnswerExamples, ConversationExample, EndpointExample, MarketingLang } from '../copy/types';
import { isolateLatin } from '../site/isolate-latin';

const card = 'min-w-0 rounded-xl border border-border bg-card p-5 sm:p-6';
const caption = 'mt-3 text-muted-foreground text-xs leading-6';

/** The same reader chat twice: a question the docs answer, and one they don't. */
export function AnswerPair({ example, lang }: { example: AnswerExamples; lang: MarketingLang }) {
  const { answered, refused } = example;
  const t = (text: string) => isolateLatin(text, lang);
  return (
    <figure className="min-w-0">
      <div className="grid gap-5 md:grid-cols-2">
        <div className={card}>
          <h3 className="font-semibold text-lg leading-8">{answered.title}</h3>
          <p className="mt-4 font-medium text-sm leading-7">{t(answered.question)}</p>
          <p className="mt-2 text-sm leading-7">{t(answered.answer)}</p>
          <p className="mt-4 text-muted-foreground text-sm leading-7">
            {answered.sourceLabel} <span className="text-foreground">{t(answered.source)}</span>
          </p>
        </div>
        <div className={card}>
          <h3 className="font-semibold text-lg leading-8">{refused.title}</h3>
          <p className="mt-4 font-medium text-sm leading-7">{t(refused.question)}</p>
          <p className="mt-2 text-sm leading-7">{t(refused.answer)}</p>
          <p className="mt-4 text-muted-foreground text-sm leading-7">{refused.support}</p>
          <p className="mt-2 text-muted-foreground text-sm leading-7">{refused.after}</p>
        </div>
      </div>
      <figcaption className={caption}>{example.caption}</figcaption>
    </figure>
  );
}

export function Conversation({ example, lang }: { example: ConversationExample; lang: MarketingLang }) {
  return (
    <figure className="min-w-0">
      <dl className={`${card} space-y-5`}>
        {example.turns.map((turn) => (
          <div key={turn.text}>
            <dt className="text-muted-foreground text-xs leading-6">{example[turn.from]}</dt>
            <dd className="mt-1 text-sm leading-7">{isolateLatin(turn.text, lang)}</dd>
          </div>
        ))}
      </dl>
      <figcaption className={caption}>{example.caption}</figcaption>
    </figure>
  );
}

/** The description follows the page direction; everything a client sends stays left to right. */
export function Endpoint({ example, lang }: { example: EndpointExample; lang: MarketingLang }) {
  return (
    <figure className="min-w-0">
      <div className={card}>
        <h3 className="font-semibold text-lg leading-8">{example.title}</h3>
        <p className="mt-2">
          <code dir="ltr" className="break-words font-mono text-sm">
            {example.operation}
          </code>
        </p>
        <p className="mt-3 text-sm leading-7">{isolateLatin(example.description, lang)}</p>
        <h4 className="mt-5 font-medium text-sm leading-7">{example.fieldsLabel}</h4>
        <dl className="mt-1 space-y-2 text-sm leading-7">
          {example.fields.map((field) => (
            <div key={field.name} className="flex flex-wrap gap-x-3">
              <dt>
                <code dir="ltr" className="font-mono">
                  {field.name}
                </code>
              </dt>
              <dd className="text-muted-foreground">{isolateLatin(field.description, lang)}</dd>
            </div>
          ))}
        </dl>
        <h4 className="mt-5 font-medium text-sm leading-7">{example.requestLabel}</h4>
        <pre dir="ltr" className="mt-2 whitespace-pre-wrap break-words rounded-lg bg-muted p-4 text-left font-mono text-xs leading-6">
          <code>{example.request}</code>
        </pre>
      </div>
      <figcaption className={caption}>{example.caption}</figcaption>
    </figure>
  );
}
