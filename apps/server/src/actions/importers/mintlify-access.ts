import { settings_import_mintlify_hidden as hiddenMessage } from '@nibleaf/i18n/messages/settings_import_mintlify_hidden';
import { settings_import_mintlify_inseparable as inseparableMessage } from '@nibleaf/i18n/messages/settings_import_mintlify_inseparable';
import { settings_import_mintlify_more as moreMessage } from '@nibleaf/i18n/messages/settings_import_mintlify_more';
import { settings_import_mintlify_omitted as omittedMessage } from '@nibleaf/i18n/messages/settings_import_mintlify_omitted';
import { settings_import_mintlify_private as privateMessage } from '@nibleaf/i18n/messages/settings_import_mintlify_private';
import { settings_import_mintlify_restricted as restrictedMessage } from '@nibleaf/i18n/messages/settings_import_mintlify_restricted';
import { settings_import_mintlify_search as searchMessage } from '@nibleaf/i18n/messages/settings_import_mintlify_search';
import { settings_import_mintlify_signin as signinMessage } from '@nibleaf/i18n/messages/settings_import_mintlify_signin';
import { settings_import_mintlify_signinone as signinoneMessage } from '@nibleaf/i18n/messages/settings_import_mintlify_signinone';
import { settings_import_mintlify_unchecked as uncheckedMessage } from '@nibleaf/i18n/messages/settings_import_mintlify_unchecked';
import { settings_import_mintlify_under as underMessage } from '@nibleaf/i18n/messages/settings_import_mintlify_under';
import { settings_import_mintlify_unreadable as unreadableMessage } from '@nibleaf/i18n/messages/settings_import_mintlify_unreadable';
import { MAX_IMPORT_FILES, readDisplaySettings } from './content';
import { readImportFrontmatter } from './import-frontmatter';
import { mintlifyFlags, type NavNode } from './mintlify-mapping';
import { filterVisibility } from './mintlify-visibility';
import { repositoryFileName } from './repository-file';

interface GroupAccess {
  public?: boolean;
  hidden?: boolean;
}

const settings = (raw: string) => {
  const { data, body, source } = readImportFrontmatter(raw);
  const flags = mintlifyFlags(data ?? {});
  const signIn = flags.public !== undefined || flags.restricted || (!data && /^\s*["']?(groups|public)["']?\s*:/im.test(source ?? ''));
  return { body, flags, signIn, source, unreadable: data ? undefined : body };
};

const mintlifyPage = (raw: string) => {
  const { body, flags, signIn, unreadable, source } = settings(raw);
  // Match the original importer for titles, icons, tags and translation keys.
  const meta: Record<string, string> = unreadable === undefined ? readDisplaySettings(source ?? '') : {};
  return { data: flags, meta, signIn, unreadable, ...filterVisibility(unreadable === undefined ? body : '') };
};

const messages = {
  restricted: restrictedMessage,
  private: privateMessage,
  under: underMessage,
  unreadable: unreadableMessage,
  hidden: hiddenMessage,
  inseparable: inseparableMessage,
  omitted: omittedMessage,
  search: searchMessage,
};

export class MintlifyAccess {
  private readonly groups = new Map<string, GroupAccess>();
  private readonly files = new Map<keyof typeof messages, Set<string>>();
  private readonly pages = new Map<string, ReturnType<typeof mintlifyPage>>();
  private readonly unmarked = new Set<string>();
  private unchecked = 0;

  constructor(
    private readonly load: (file: string) => Promise<string | null>,
    private signIn: boolean,
  ) {}

  // One source can appear under several headings or be rediscovered through a link.
  // A restriction anywhere follows that file, even across languages and versions.
  navigation(nodes: readonly NavNode[], parent: GroupAccess = {}) {
    for (const node of nodes) {
      const other = node.kind === 'group' ? node : this.groups.get(node.path);
      const access = {
        hidden: parent.hidden || node.hidden || other?.hidden,
        public: parent.public === false || node.public === false ? false : (other?.public ?? node.public ?? parent.public),
      };
      if (node.kind === 'group') this.navigation(node.children, access);
      else this.groups.set(node.path, access);
    }
  }

  async page(file: string) {
    const cached = this.pages.get(file);
    if (cached) return cached;
    const raw = await this.load(file);
    if (raw === null) return;
    const page = mintlifyPage(raw);
    this.pages.set(file, page);
    if (page.signIn) this.signIn = true;
    return page;
  }

  async detectSignIn(
    resolve: (path: string) => string | undefined,
    blobs: ReadonlySet<string>,
    baseDir: string,
    fetchText: (file: string, signal: AbortSignal) => Promise<string | null>,
  ) {
    // Check files needed for the import first, including linked pages skipped for language.
    for (const path of this.groups.keys()) {
      if (this.signIn || this.pages.size >= MAX_IMPORT_FILES) break;
      const file = resolve(path);
      if (file) await this.page(file);
    }
    if (this.signIn) return;
    const candidates = [...blobs].filter(
      (file) =>
        file.startsWith(baseDir) &&
        /\.mdx?$/i.test(file) &&
        !this.pages.has(file) &&
        !file
          .slice(baseDir.length)
          .split('/')
          .slice(0, -1)
          .some((folder) => folder.startsWith('.') || folder === 'node_modules'),
    );
    this.unchecked = candidates.length;
    const limit = Math.min(candidates.length, MAX_IMPORT_FILES - this.pages.size);
    if (limit <= 0) return;

    const controller = new AbortController();
    const { signal } = controller;
    const stopped = new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
    const timer = setTimeout(() => controller.abort(), 10_000);
    let failures = 0;
    const check = async (file: string) => {
      const raw = await fetchText(file, signal).catch(() => null);
      if (signal.aborted) return;
      if (raw === null) {
        if (++failures >= 3) controller.abort();
        return;
      }
      this.unchecked--;
      if (settings(raw).signIn) {
        this.signIn = true;
        controller.abort();
      }
    };
    try {
      for (let i = 0; i < limit && !signal.aborted; i += 10) {
        await Promise.race([stopped, Promise.all(candidates.slice(i, Math.min(i + 10, limit)).map(check))]);
      }
    } finally {
      clearTimeout(timer);
    }
  }

  fields(path: string, file: string, data: ReturnType<typeof mintlifyFlags>) {
    const page = this.pages.get(file);
    if (page?.omitted && !page.unsafe) this.note('omitted', file);
    const group = this.groups.get(path);
    const hidden = group?.hidden || data?.hidden === true;
    const noindex = hidden || data?.noindex === true;
    let reason: Exclude<keyof typeof messages, 'search'> | undefined;
    if (page?.unreadable !== undefined) reason = 'unreadable';
    else if (page?.unsafe) reason = 'inseparable';
    else if (data.restricted) reason = 'restricted';
    else if (data.public === false) reason = 'private';
    else if (group?.public === false) reason = 'under';
    else if (hidden) reason = 'hidden';
    const unmarked = !reason && this.signIn && !group?.public && data?.public !== true;
    if (unmarked) this.unmarked.add(file);
    if (reason) this.note(reason, file);
    if (noindex) this.note('search', file);
    return { ...(reason || unmarked ? { hidden: true } : {}), ...(noindex ? { noindex: true as const } : {}) };
  }

  private note(reason: keyof typeof messages, file: string) {
    const names = this.files.get(reason) ?? new Set<string>();
    names.add(file);
    this.files.set(reason, names);
  }

  warnings() {
    const lines: string[] = [];
    if (!this.signIn && this.unchecked) lines.push(uncheckedMessage({ count: this.unchecked }));
    if (this.unmarked.size) lines.push(this.unmarked.size === 1 ? signinoneMessage() : signinMessage({ count: this.unmarked.size }));
    for (const reason of Object.keys(messages) as Array<keyof typeof messages>) {
      const names = this.files.get(reason);
      if (!names) continue;
      const files = [...names]
        .slice(0, 20)
        .map((file) => repositoryFileName(file, 'the file'))
        .join(', ');
      lines.push(messages[reason]({ count: names.size, files: names.size > 20 ? moreMessage({ files, count: names.size - 20 }) : files }));
    }
    return lines;
  }
}
