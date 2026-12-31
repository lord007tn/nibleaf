import { ArabicShell } from '../arabic-shell';
import { graderAr } from '../copy/rtl-grader.ar';
import { rubricAr } from '../copy/rtl-rubric.ar';
import { useMarketingData } from '../page-data';
import { Grader, loadGrader, TOOL_PATH } from './tools-rtl-documentation-readiness';

export const load = () => loadGrader('ar', graderAr);
export function Page() {
  const { stars } = useMarketingData<typeof load>();
  return (
    <ArabicShell stars={stars} englishHref={TOOL_PATH}>
      <Grader lang="ar" copy={graderAr} rubric={rubricAr} />
    </ArabicShell>
  );
}
