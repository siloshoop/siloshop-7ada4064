import { Link, useSearchParams } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { LISTING_SECTIONS, listingSection } from '@/lib/listingSections';
import { useFeatureFlags } from '@/hooks/useFeatureFlags';
import { enabledSections } from '@/lib/storefrontFeatures';
export default function ListingSectionNav() {
  const [params] = useSearchParams();
  const { flags } = useFeatureFlags();
  const enabled = enabledSections(flags);
  // Owner switches: a disabled section has no entry point; with none enabled the bar is absent.
  if (enabled.length === 0) return null;
  const section=listingSection(params.get('section'));
  return <nav aria-label="أقسام السوق" className="flex min-w-0 gap-2 py-3">
    {LISTING_SECTIONS.filter(s=>enabled.includes(s.value)).map(s=><Button key={s.value} asChild variant={section===s.value?'default':'outline'} className="min-w-0 flex-1 whitespace-normal px-2 text-sm"><Link to={`/search?section=${s.value}`}>{s.label}</Link></Button>)}
  </nav>;
}
