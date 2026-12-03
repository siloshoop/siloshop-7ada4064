import { Link, useSearchParams } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { LISTING_SECTIONS, listingSection } from '@/lib/listingSections';
export default function ListingSectionNav() {
  const [params] = useSearchParams();
  const section=listingSection(params.get('section'));
  return <nav aria-label="أقسام السوق" className="flex min-w-0 gap-2 py-3">
    {LISTING_SECTIONS.map(s=><Button key={s.value} asChild variant={section===s.value?'default':'outline'} className="min-w-0 flex-1 whitespace-normal px-2 text-sm"><Link to={`/search?section=${s.value}`}>{s.label}</Link></Button>)}
  </nav>;
}
