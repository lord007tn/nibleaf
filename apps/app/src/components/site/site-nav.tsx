import { cn } from '@nibleaf/design-system/lib/utils';
import { blockDirection } from '@nibleaf/shared/script-direction';
import { startsUngroupedBlock } from '@nibleaf/shared/site-nav';
import { ChevronRight } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { PageIcon } from '@/components/site/page-icon';
import { useSiteReader } from '@/components/site/site-reader-context';
import type { NavNode } from '@/hooks/api';
import { siteHref } from '@/lib/site-paths';

/** A label two lines can't hold shows its whole title in a tooltip on hover. A
 *  label that fits gets none, so a screen reader doesn't hear the title twice and
 *  the pointer doesn't raise a tooltip that repeats what's on screen. Measured at
 *  that moment, after layout; the control's accessible name doesn't change.
 *  Keyboard focus doesn't show native tooltips, so a focused control's label
 *  also unclamps to its full text (`in-focus-visible:line-clamp-none`). */
const showClampedTitle = (event: { currentTarget: HTMLElement }) => {
  const label = event.currentTarget.querySelector<HTMLElement>('[data-nav-label]');
  if (!label) return;
  if (label.scrollHeight > label.clientHeight + 1) label.title = label.textContent ?? '';
  else label.removeAttribute('title');
};

/** First navigable page in document order — used to highlight the home page's entry. */
export function firstLeafPath(nodes: NavNode[]): string | undefined {
  for (const node of nodes) {
    if (node.kind === 'GROUP') {
      const child = firstLeafPath(node.children);
      if (child) {
        return child;
      }
    } else {
      return node.path;
    }
  }
  return undefined;
}

/** The first pages in sidebar order (groups flattened) — offered as search
 *  suggestions before the reader types. */
export function leadingPages(nodes: NavNode[], limit: number): NavNode[] {
  const pages: NavNode[] = [];
  const visit = (items: NavNode[]) => {
    for (const node of items) {
      if (pages.length >= limit) return;
      if (node.kind === 'PAGE') pages.push(node);
      visit(node.children);
    }
  };
  visit(nodes);
  return pages;
}

const containsPath = (node: NavNode, path: string): boolean =>
  (node.kind === 'PAGE' && node.path === path) || node.children.some((child) => containsPath(child, path));

/** API references are deployment resources, not branch-backed pages, so their
 *  link must stay stable while browsing a non-default docs version. */
export const isVersionIndependentNavNode = (node: Pick<NavNode, 'id'>): boolean => node.id.startsWith('openapi:');

/** Pages with subpages collapse like virtual categories: only the branch
 *  holding the current page starts expanded. The link keeps navigating; the
 *  adjacent chevron toggles the subtree. Collapsed subpages stay in the DOM,
 *  hidden, so server HTML keeps every link for crawlers. */
function NavLink({
  node,
  projectId,
  currentPath,
  lang,
  version,
  depth,
  toggleLabel,
  rail,
  blockStart,
}: NavItemProps & { node: NavNode; rail?: boolean; blockStart?: boolean }) {
  const languages = useSiteReader()?.languages;
  const active = currentPath === node.path;
  const hasChildren = node.children.length > 0;
  const [open, setOpen] = useState(() => containsPath(node, currentPath));
  useEffect(() => {
    if (containsPath(node, currentPath)) {
      setOpen(true);
    }
  }, [currentPath, node]);
  const id = useId();
  const linkId = `${id}-link`;
  const toggleId = `${id}-toggle`;
  const childrenId = `${id}-children`;
  return (
    // A page after a section starts its own unlabelled block, spaced like a section.
    <li className={blockStart ? 'mt-7' : undefined} data-nav-block-start={blockStart ? '' : undefined}>
      <div className="flex items-start gap-0.5 pointer-coarse:items-center">
        <a
          id={linkId}
          onFocus={showClampedTitle}
          onPointerEnter={showClampedTitle}
          href={siteHref(projectId, node.path, { lang, version: isVersionIndependentNavNode(node) ? undefined : version, languages })}
          aria-current={active ? 'page' : undefined}
          className={cn(
            // Touch screens get 44px rows; mouse and trackpad keep the dense list.
            'relative flex min-w-0 flex-1 items-start gap-2.5 rounded-lg px-2.5 py-1.5 text-sm transition-colors pointer-coarse:min-h-11 pointer-coarse:items-center',
            // On hover the title turns to the foreground, and so does a tag: its
            // small accent text on its own tint over the hover wash fell below AA
            // (#731), while the foreground reads on any of these surfaces.
            active
              ? 'bg-primary/10 font-medium text-primary'
              : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground hover:[&_[data-nav-tag]]:text-foreground',
            // Entries in a railed list recolor their segment of the rail when active.
            rail && active && 'before:absolute before:-start-[13px] before:inset-y-1 before:w-[1.5px] before:rounded-full before:bg-primary',
          )}
        >
          <PageIcon name={node.icon} className={cn('mt-0.5 size-4 shrink-0', active ? 'text-primary' : 'text-muted-foreground/80')} />
          {/* The title gets the whole row: long titles wrap onto a second line
              instead of losing their end to an ellipsis, and a tag sits on its
              own small line under the title rather than in a column beside it. */}
          <span className="flex min-w-0 flex-1 flex-col items-start gap-1">
            <span
              className="line-clamp-2 min-w-0 max-w-full break-words in-focus-visible:line-clamp-none"
              dir={blockDirection(node.title)}
              data-nav-label
            >
              {node.title}
            </span>
            {node.tag ? (
              <span
                className={cn(
                  'max-w-full break-words rounded-full px-1.5 py-0.5 font-medium text-[10px] text-primary uppercase leading-none tracking-wide',
                  // The accent shade is chosen to read on one 10% tint. An active
                  // row already draws it, so the tag outlines itself instead of
                  // stacking a second tint under its small text (#678).
                  active ? 'ring-1 ring-primary/40 ring-inset' : 'bg-primary/10',
                )}
                data-nav-tag
                dir={blockDirection(node.tag)}
              >
                {node.tag}
              </span>
            ) : null}
          </span>
        </a>
        {hasChildren ? (
          <button
            id={toggleId}
            type="button"
            onClick={() => setOpen((value) => !value)}
            aria-expanded={open}
            aria-controls={childrenId}
            aria-label={toggleLabel}
            aria-labelledby={`${toggleId} ${linkId}`}
            className="mt-0.5 grid size-7 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground pointer-coarse:mt-0 transition-colors hover:bg-muted/60 hover:text-foreground pointer-coarse:size-11"
          >
            <ChevronRight className={cn('size-3.5 transition-transform rtl:-scale-x-100', open && 'rotate-90 rtl:-rotate-90')} />
          </button>
        ) : null}
      </div>
      {hasChildren ? (
        <NavItems
          id={childrenId}
          hidden={!open}
          nodes={node.children}
          projectId={projectId}
          currentPath={currentPath}
          depth={depth + 1}
          lang={lang}
          version={version}
          toggleLabel={toggleLabel}
          rail
        />
      ) : null}
    </li>
  );
}

/** Top-level groups render as Mintlify-style section headers (sentence case,
 *  semibold, generous spacing). They stay collapsible — the chevron only shows
 *  on hover so the resting state reads as a plain heading. */
function NavSection({ node, projectId, currentPath, lang, version, depth, toggleLabel }: NavItemProps & { node: NavNode }) {
  const [open, setOpen] = useState(true);
  // A reader may collapse a section, then reach one of its pages from search or
  // a link: reopen it so the current page is never hidden in the sidebar.
  useEffect(() => {
    if (containsPath(node, currentPath)) {
      setOpen(true);
    }
  }, [currentPath, node]);
  // The list it opens and closes (P3-PUB-029); named only while it is rendered.
  const childrenId = useId();
  return (
    <li className="mt-7 first:mt-1">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        onFocus={showClampedTitle}
        onPointerEnter={showClampedTitle}
        aria-expanded={open}
        aria-controls={open && node.children.length > 0 ? childrenId : undefined}
        className="group flex w-full cursor-pointer items-start justify-between gap-2 rounded-md px-2.5 py-1 text-start font-semibold text-foreground text-sm pointer-coarse:min-h-11 pointer-coarse:items-center"
      >
        <span className="line-clamp-2 min-w-0 break-words in-focus-visible:line-clamp-none" dir={blockDirection(node.title)} data-nav-label>
          {node.title}
        </span>
        {/* Resting state hides the chevron on fine pointers only; keyboard focus,
            touch devices, and the collapsed state always show it. */}
        <ChevronRight
          className={cn(
            'mt-[3px] size-3.5 shrink-0 text-muted-foreground opacity-0 transition-all group-hover:opacity-100 group-focus-visible:opacity-100 pointer-coarse:opacity-100 rtl:-scale-x-100',
            open ? 'rotate-90 rtl:-rotate-90' : 'opacity-100',
          )}
        />
      </button>
      {open && node.children.length > 0 ? (
        <div className="mt-1" id={childrenId}>
          <NavItems
            nodes={node.children}
            projectId={projectId}
            currentPath={currentPath}
            depth={depth + 1}
            lang={lang}
            version={version}
            toggleLabel={toggleLabel}
          />
        </div>
      ) : null}
    </li>
  );
}

/** Nested groups render as collapsible rows styled like items. */
function NavSubGroup({ node, projectId, currentPath, lang, version, depth, toggleLabel }: NavItemProps & { node: NavNode }) {
  // Imported taxonomies can contain hundreds of pages. Keep only the active
  // virtual category expanded so the sidebar is scannable on first load; hand-
  // authored nested groups preserve their existing expanded behaviour.
  const [open, setOpen] = useState(() => !node.id.startsWith('category:') || containsPath(node, currentPath));
  useEffect(() => {
    if (containsPath(node, currentPath)) {
      setOpen(true);
    }
  }, [currentPath, node]);
  const childrenId = useId();
  return (
    <li>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        onFocus={showClampedTitle}
        onPointerEnter={showClampedTitle}
        aria-expanded={open}
        aria-controls={open && node.children.length > 0 ? childrenId : undefined}
        className="flex w-full cursor-pointer items-start gap-2 rounded-lg px-2.5 py-1.5 text-start font-medium text-muted-foreground text-sm transition-colors hover:bg-muted/60 hover:text-foreground pointer-coarse:min-h-11 pointer-coarse:items-center"
      >
        <ChevronRight className={cn('mt-[3px] size-3.5 shrink-0 transition-transform rtl:-scale-x-100', open && 'rotate-90 rtl:-rotate-90')} />
        {node.icon ? <PageIcon name={node.icon} className="mt-[3px] size-3.5 shrink-0 text-muted-foreground/80" /> : null}
        <span className="line-clamp-2 min-w-0 break-words in-focus-visible:line-clamp-none" dir={blockDirection(node.title)} data-nav-label>
          {node.title}
        </span>
      </button>
      {open && node.children.length > 0 ? (
        <div id={childrenId}>
          <NavItems
            nodes={node.children}
            projectId={projectId}
            currentPath={currentPath}
            depth={depth + 1}
            lang={lang}
            version={version}
            toggleLabel={toggleLabel}
            rail
          />
        </div>
      ) : null}
    </li>
  );
}

interface NavItemProps {
  projectId: string;
  currentPath: string;
  depth: number;
  lang?: string;
  /** Non-default version path prefix, e.g. "next". Default/latest is undefined. */
  version?: string;
  /** Accessible label prefix for a page's subpage toggle. */
  toggleLabel: string;
}

function NavItems({ id, hidden, nodes, rail, ...rest }: NavItemProps & { id?: string; hidden?: boolean; nodes: NavNode[]; rail?: boolean }) {
  return (
    <ul id={id} hidden={hidden} className={cn('space-y-px', rail && 'ms-3 border-border/70 border-s ps-3')}>
      {nodes.map((node, index) => {
        if (node.kind === 'GROUP') {
          if (!firstLeafPath(node.children)) return null;
          return rest.depth === 0 ? <NavSection key={node.id} node={node} {...rest} /> : <NavSubGroup key={node.id} node={node} {...rest} />;
        }
        return <NavLink blockStart={rest.depth === 0 && startsUngroupedBlock(nodes, index)} key={node.id} node={node} rail={rail} {...rest} />;
      })}
    </ul>
  );
}

/** The toggle needs JavaScript, so without it collapsed subpages stay open. One
 *  rule at the root avoids nesting `noscript`, which breaks parsing when scripts run.
 *  Tailwind's `[hidden]` rule is `!important` in the `base` layer, and a layered
 *  `!important` beats an unlayered one, so this rule has to join that layer. */
const SHOW_SUBPAGES_WITHOUT_SCRIPT = '@layer base{nav[data-site-nav] ul[hidden]{display:block!important}}';

const isScrollable = (element: HTMLElement): boolean => {
  const { overflowX, overflowY } = getComputedStyle(element);
  const scrolls = (value: string) => value === 'auto' || value === 'scroll';
  return (scrolls(overflowY) && element.scrollHeight > element.clientHeight) || (scrolls(overflowX) && element.scrollWidth > element.clientWidth);
};

/** Bring the current page's link into view inside the sidebar (or drawer)
 * scroller, like `scrollIntoView({ block: 'nearest' })` but without ever
 * scrolling the page itself: only the nav's own scroll viewport moves, and only
 * when the link is outside it. */
export function revealCurrentNavLink(nav: HTMLElement): void {
  const link = nav.querySelector<HTMLElement>('a[aria-current="page"]');
  if (!link || link.closest('[hidden]')) return;
  let viewport = nav.parentElement;
  while (viewport && viewport !== document.body && !isScrollable(viewport)) viewport = viewport.parentElement;
  if (!viewport || viewport === document.body || viewport === document.documentElement) return;
  const frame = viewport.getBoundingClientRect();
  const target = link.getBoundingClientRect();
  const margin = 24;
  if (target.top < frame.top) viewport.scrollTop -= frame.top - target.top + margin;
  else if (target.bottom > frame.bottom) viewport.scrollTop += target.bottom - frame.bottom + margin;
}

/** `revealCurrentNavLink` for the server's HTML: it runs while the page is still
 * parsing, right after the nav, so a long sidebar first paints at the current
 * page instead of jumping there once JavaScript loads (#965). Written by hand,
 * not taken from the function's source, which a build renames; the tests run
 * both over the same layouts. It takes no input, and like the banner's script
 * (site-banner.tsx) it is inert when React renders it in the browser. */
export const revealCurrentNavLinkScript =
  "(function(){try{var s=document.currentScript,n=s&&s.previousElementSibling,l=n&&n.matches('nav[data-site-nav]')&&n.querySelector('a[aria-current=\"page\"]');if(!l||l.closest('[hidden]'))return;var r=/^(auto|scroll)$/,v=n.parentElement,c;for(;v&&v!==document.body;v=v.parentElement){c=getComputedStyle(v);if(r.test(c.overflowY)&&v.scrollHeight>v.clientHeight||r.test(c.overflowX)&&v.scrollWidth>v.clientWidth)break}if(!v||v===document.body)return;var f=v.getBoundingClientRect(),t=l.getBoundingClientRect();if(t.top<f.top)v.scrollTop-=f.top-t.top+24;else if(t.bottom>f.bottom)v.scrollTop+=t.bottom-f.bottom+24}catch(_){}})();";

export function SiteNav({
  nodes,
  projectId,
  currentPath,
  lang,
  version,
  toggleLabel,
  label,
  revealBeforeHydration,
}: {
  nodes: NavNode[];
  projectId: string;
  currentPath: string;
  lang?: string;
  version?: string;
  toggleLabel: string;
  /** Accessible name that tells this page list apart from the header links. */
  label?: string;
  /** Set on the nav the server renders in view: scrolls to the current page
   *  before hydration, in an inline script with this CSP nonce. */
  revealBeforeHydration?: { nonce?: string };
}) {
  const navRef = useRef<HTMLElement>(null);
  // Sections expand in their own effects, so wait a frame for that render
  // before measuring where the current link landed.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-run whenever the current page changes.
  useEffect(() => {
    const nav = navRef.current;
    if (!nav) return;
    const frame = requestAnimationFrame(() => revealCurrentNavLink(nav));
    return () => cancelAnimationFrame(frame);
  }, [currentPath]);
  return (
    <>
      <nav data-site-nav="" aria-label={label} ref={navRef}>
        <noscript>
          <style>{SHOW_SUBPAGES_WITHOUT_SCRIPT}</style>
        </noscript>
        <NavItems nodes={nodes} projectId={projectId} currentPath={currentPath} depth={0} lang={lang} version={version} toggleLabel={toggleLabel} />
      </nav>
      {/* Browsers blank the nonce attribute after parsing, hence the suppressed warning. */}
      {revealBeforeHydration ? (
        <script
          nonce={revealBeforeHydration.nonce}
          suppressHydrationWarning
          // biome-ignore lint/security/noDangerouslySetInnerHtml: a constant script with no input.
          dangerouslySetInnerHTML={{ __html: revealCurrentNavLinkScript }}
        />
      ) : null}
    </>
  );
}
