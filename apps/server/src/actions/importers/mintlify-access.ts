import { settings_import_mintlify_hidden as hiddenMessage } from '@nibleaf/i18n/messages/settings_import_mintlify_hidden';
import { settings_import_mintlify_private as privateMessage } from '@nibleaf/i18n/messages/settings_import_mintlify_private';
import { settings_import_mintlify_restricted as restrictedMessage } from '@nibleaf/i18n/messages/settings_import_mintlify_restricted';
import { settings_import_mintlify_search as searchMessage } from '@nibleaf/i18n/messages/settings_import_mintlify_search';
import { settings_import_mintlify_signin as signinMessage } from '@nibleaf/i18n/messages/settings_import_mintlify_signin';
import { settings_import_mintlify_signinone as signinoneMessage } from '@nibleaf/i18n/messages/settings_import_mintlify_signinone';
import { settings_import_mintlify_under as underMessage } from '@nibleaf/i18n/messages/settings_import_mintlify_under';
import { settings_import_mintlify_unreadable as unreadableMessage } from '@nibleaf/i18n/messages/settings_import_mintlify_unreadable';
import { MAX_IMPORT_FILES } from './content';
import { readImportFrontmatter } from './import-frontmatter';
import type { NavNode } from './mintlify-mapping';
import { repositoryFileName } from './repository-file';

interface GroupAccess {
  public?: boolean;
  hidden?: boolean;
}

const mintlifyPage = (raw: string) => {
  const { data, body } = readImportFrontmatter(raw);
  const meta: Record<string, string> = {};
  for (const [key, value] of Object.entries(data ?? {})) {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') meta[key.toLowerCase()] = String(value);
  }
  return { data, meta, body: data ? body : '', unreadable: data ? undefined : body };
};

const messages = {
  restricted: restrictedMessage,
  private: privateMessage,
  under: underMessage,
  unreadable: unreadableMessage,
  hidden: hiddenMessage,
  search: searchMessage,
};

export class MintlifyAccess {
  private readonly groups = new Map<string, GroupAccess>();
  private readonly files = new Map<keyof typeof messages, string[]>();
  private readonly pages = new Map<string, ReturnType<typeof mintlifyPage>>();
  private unmarked = 0;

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
        hidden: parent.hidden || other?.hidden,
        public: parent.public === false ? false : (other?.public ?? parent.public),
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
    return page;
  }

  async detectSignIn(resolve: (path: string) => string | undefined) {
    let checked = 0;
    for (const path of this.groups.keys()) {
      if (this.signIn || checked++ >= MAX_IMPORT_FILES) break;
      const file = resolve(path);
      if (!file) continue;
      const data = (await this.page(file))?.data;
      if (data && (Object.hasOwn(data, 'public') || Object.hasOwn(data, 'groups'))) this.signIn = true;
    }
  }

  fields(path: string, file: string, data: Record<string, unknown> | undefined) {
    const group = this.groups.get(path);
    const hidden = group?.hidden || data?.hidden === true;
    const noindex = hidden || data?.noindex === true;
    let reason: Exclude<keyof typeof messages, 'search'> | undefined;
    if (!data) reason = 'unreadable';
    else if (Object.hasOwn(data, 'groups')) reason = 'restricted';
    else if (Object.hasOwn(data, 'public') && data.public !== true) reason = 'private';
    else if (group?.public === false) reason = 'under';
    else if (hidden) reason = 'hidden';
    const unmarked = !reason && this.signIn && !group?.public && data?.public !== true;
    if (unmarked) this.unmarked++;
    if (reason) this.note(reason, file);
    if (noindex) this.note('search', file);
    return { ...(reason || unmarked ? { hidden: true } : {}), ...(noindex ? { noindex: true as const } : {}) };
  }

  private note(reason: keyof typeof messages, file: string) {
    const names = this.files.get(reason) ?? [];
    names.push(repositoryFileName(file, 'the file'));
    this.files.set(reason, names);
  }

  warnings() {
    const lines: string[] = [];
    if (this.unmarked) lines.push(this.unmarked === 1 ? signinoneMessage() : signinMessage({ count: this.unmarked }));
    for (const reason of Object.keys(messages) as Array<keyof typeof messages>) {
      const names = this.files.get(reason);
      if (names) lines.push(messages[reason]({ count: names.length, files: names.join(', ') }));
    }
    return lines;
  }
}
