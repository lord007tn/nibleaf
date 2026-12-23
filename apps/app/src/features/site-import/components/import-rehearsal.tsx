import { Badge } from '@nibleaf/design-system/components/ui/badge';
import { Button } from '@nibleaf/design-system/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@nibleaf/design-system/components/ui/collapsible';
import { DataList, DataListItem } from '@nibleaf/design-system/components/ui/data-list';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@nibleaf/design-system/components/ui/dropdown-menu';
import { SettingsSection, SettingsSectionBody } from '@nibleaf/design-system/components/ui/settings-section';
import { useLocale } from '@nibleaf/i18n/react';
import type { ImportRehearsal as Report } from '@nibleaf/shared/import-rehearsal';
import { ArrowRight, ChevronDown, Download, DownloadCloud } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { downloadText } from '@/lib/download-text';
import { useFormatters } from '@/lib/format';
import { languageName } from '@/lib/language-name';
import {
  type RehearsalRow,
  type RehearsalSection,
  type RehearsalWording,
  recreatesPages,
  rehearsalCounts,
  rehearsalFileName,
  rehearsalMarkdown,
  rehearsalSections,
} from '../model/rehearsal-report';

const FIRST_ROWS = 20;
const MORE_ROWS = 100;

/** Repository text as it is written: an address or file, never a link. */
function Literal({ children }: { children: string }) {
  return (
    <span className="break-all font-mono" dir="ltr">
      {children}
    </span>
  );
}

function Row({ row }: { row: RehearsalRow }) {
  const { t } = useLocale();
  const address = row.code ? (
    <span className="inline-flex min-w-0 flex-wrap items-center gap-x-1.5">
      <Literal>{row.code}</Literal>
      {row.to ? (
        <>
          <ArrowRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground rtl:-scale-x-100" />
          <Literal>{row.to}</Literal>
        </>
      ) : null}
    </span>
  ) : null;
  const [first, ...others] = row.notes;
  const titled = row.title !== undefined || address !== null;
  const notes = titled ? row.notes : others;
  return (
    <DataListItem
      badges={row.changed ? <Badge variant="secondary">{t('settings.import.rehearsal.changed')}</Badge> : null}
      description={row.title !== undefined ? address : null}
      meta={
        notes.length > 0 || row.file ? (
          <>
            {notes.map((note) => (
              <span key={note}>{note}</span>
            ))}
            {row.file ? <Literal>{row.file}</Literal> : null}
          </>
        ) : null
      }
      title={row.title !== undefined ? <span dir="auto">{row.title}</span> : (address ?? first)}
    />
  );
}

function Rows({ section, format }: { section: RehearsalSection; format: (value: number) => string }) {
  const { t } = useLocale();
  const list = useRef<HTMLUListElement>(null);
  const [visible, setVisible] = useState(FIRST_ROWS);
  const { rows, total } = section;
  const showMore = () => {
    flushSync(() => setVisible(visible + MORE_ROWS));
    // The button may be gone: continue from the first row it added.
    const added = list.current?.children[visible];
    if (!(added instanceof HTMLElement)) return;
    added.tabIndex = -1;
    added.focus();
  };
  return (
    <>
      <DataList aria-label={section.title} ref={list}>
        {rows.slice(0, visible).map((row, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a report's rows never change or reorder, and can repeat
          <Row key={index} row={row} />
        ))}
      </DataList>
      {rows.length > visible ? (
        <div className="px-4 pb-3 sm:px-5">
          <Button onClick={showMore} size="sm" type="button" variant="outline">
            {t('settings.import.rehearsal.more')}
          </Button>
        </div>
      ) : total > rows.length ? (
        <p className="px-4 pb-3 text-muted-foreground text-xs sm:px-5">
          {t('settings.import.rehearsal.cut', { shown: format(rows.length), total: format(total) })}
        </p>
      ) : null}
    </>
  );
}

function Section({ section, format }: { section: RehearsalSection; format: (value: number) => string }) {
  if (section.urgent) {
    return (
      <div data-section={section.id}>
        <h3 className="px-4 pt-4 font-medium text-sm sm:px-5">{section.title}</h3>
        <Rows format={format} section={section} />
      </div>
    );
  }
  return (
    <Collapsible data-section={section.id}>
      <h3>
        <CollapsibleTrigger className="group flex w-full cursor-pointer items-center gap-2 px-4 py-3 text-start font-medium text-sm outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset sm:px-5">
          {section.title}
          <span className="font-normal text-muted-foreground">{format(section.total)}</span>
          <ChevronDown
            aria-hidden
            className="ms-auto size-4 shrink-0 text-muted-foreground transition-transform group-data-[panel-open]:rotate-180"
          />
        </CollapsibleTrigger>
      </h3>
      <CollapsibleContent>
        {section.note ? <p className="px-4 pb-1 text-muted-foreground text-sm sm:px-5">{section.note}</p> : null}
        <Rows format={format} section={section} />
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * What a previewed import would do. What is lost, or stops the import, is
 * always open; the rest opens on request. Render it with a key per report, so
 * each one starts at its heading with its lists closed.
 */
export function ImportRehearsal({ report, importing, onImport }: { report: Report; importing: boolean; onImport: () => void }) {
  const { t, locale } = useLocale();
  const { number, dateTime } = useFormatters();
  const wording: RehearsalWording = { t, number, dateTime, language: (code) => languageName(code, undefined, locale) };
  const root = useRef<HTMLElement>(null);
  useEffect(() => {
    // The preview button that was pressed is above the report: continue at what it brought.
    const heading = root.current?.querySelector<HTMLElement>('h2');
    if (!heading) return;
    heading.tabIndex = -1;
    heading.focus();
  }, []);
  const fileName = rehearsalFileName(report);
  return (
    <SettingsSection
      actions={
        <>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button type="button" variant="outline">
                  <Download aria-hidden className="size-4" />
                  {t('settings.exportsSection.download')}
                  <ChevronDown aria-hidden className="size-3.5" />
                </Button>
              }
            />
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => downloadText(`${fileName}.md`, rehearsalMarkdown(report, wording), 'text/markdown')}>
                Markdown
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => downloadText(`${fileName}.json`, `${JSON.stringify(report, null, 2)}\n`, 'application/json')}>
                JSON
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          {report.importable ? (
            <Button
              // Busy keeps focus on the button, so a keyboard press doesn't drop it to the page.
              focusableWhenDisabled={importing}
              loading={importing}
              loadingText={t('settings.import.running')}
              onClick={onImport}
              type="button"
            >
              <DownloadCloud aria-hidden className="size-4" />
              {t('settings.import.run')}
            </Button>
          ) : null}
        </>
      }
      data-slot="import-rehearsal"
      description={rehearsalCounts(report, wording)}
      ref={root}
      title={t('settings.import.rehearsal.title')}
    >
      {recreatesPages(report) ? (
        <SettingsSectionBody>
          <p className="text-sm">{t('settings.import.rehearsal.replaces')}</p>
        </SettingsSectionBody>
      ) : null}
      {rehearsalSections(report, wording).map((section) => (
        <Section format={number} key={section.id} section={section} />
      ))}
    </SettingsSection>
  );
}
