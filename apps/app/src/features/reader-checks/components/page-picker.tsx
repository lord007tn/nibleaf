import { Button } from '@nibleaf/design-system/components/ui/button';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@nibleaf/design-system/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@nibleaf/design-system/components/ui/popover';
import { useT } from '@nibleaf/i18n/react';
import { ChevronsUpDown } from 'lucide-react';
import { useState } from 'react';
import type { Language, PageNode } from '@/hooks/api/types';

/** Choose one page of the site by title or address. `label` names the field:
 *  the button's own text is the chosen page. Translations can share a title and
 *  an address, so on a site with several languages each page names its own. */
export function PagePicker({
  id,
  label,
  pages,
  languages,
  firstLanguage,
  value,
  onChange,
}: {
  id: string;
  label: string;
  pages: readonly PageNode[];
  languages: readonly Language[];
  /** Code of the language whose pages are listed first. */
  firstLanguage: string;
  value: string;
  onChange: (pageId: string) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const titleOf = (page: PageNode) => page.title.trim() || t('editor.untitled');
  const selected = pages.find((page) => page.id === value);
  const text = selected ? titleOf(selected) : t('publish.questions.choosePage');
  const languageOf = (page: PageNode) => (languages.length > 1 ? languages.find((language) => language.id === page.languageId) : undefined);
  const selectedLanguage = selected && languageOf(selected)?.label;
  const isFirst = (page: PageNode) => languageOf(page)?.code === firstLanguage;
  const listed = [...pages.filter(isFirst), ...pages.filter((page) => !isFirst(page))];
  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger
        render={
          <Button
            aria-haspopup="dialog"
            aria-label={`${label}: ${text}${selectedLanguage ? ` (${selectedLanguage})` : ''}`}
            className="w-full min-w-0 justify-between font-normal"
            id={id}
            type="button"
            variant="outline"
          >
            <span className={selected ? 'min-w-0 truncate' : 'min-w-0 truncate text-muted-foreground'} dir="auto">
              {text}
            </span>
            {selectedLanguage ? <bdi className="ms-auto shrink-0 text-muted-foreground">{selectedLanguage}</bdi> : null}
            <ChevronsUpDown aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          </Button>
        }
      />
      <PopoverContent align="start" aria-label={label} className="w-(--anchor-width) min-w-64 gap-0 p-0">
        <Command
          filter={(pageId, search) => {
            const page = pages.find((candidate) => candidate.id === pageId);
            const query = search.trim().toLocaleLowerCase();
            return page && `${titleOf(page)}\n/${page.path}`.toLocaleLowerCase().includes(query) ? 1 : 0;
          }}
          label={t('editor.tree.search')}
        >
          <CommandInput placeholder={t('editor.tree.search')} />
          <CommandList>
            <CommandEmpty>{t('editor.tree.noResults')}</CommandEmpty>
            <CommandGroup>
              {listed.map((page) => (
                <CommandItem
                  data-checked={page.id === value}
                  key={page.id}
                  onSelect={() => {
                    onChange(page.id);
                    setOpen(false);
                  }}
                  value={page.id}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate" dir="auto">
                      {titleOf(page)}
                    </span>
                    <span className="block truncate text-start font-mono text-muted-foreground text-xs" dir="ltr">
                      /{page.path}
                    </span>
                  </span>
                  {languageOf(page) ? <bdi className="shrink-0 text-muted-foreground text-xs">{languageOf(page)?.label}</bdi> : null}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
