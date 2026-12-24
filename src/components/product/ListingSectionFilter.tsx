import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { LISTING_SECTIONS, type ListingSection } from '@/lib/listingSections';
export default function ListingSectionFilter({ value, onChange, sections }: { value: string; onChange: (value:string)=>void; sections?: ListingSection[] }) {
  return <Select value={value} onValueChange={onChange}>
    <SelectTrigger aria-label="قسم المنتجات" className="w-full min-w-0 sm:w-44"><SelectValue /></SelectTrigger>
    <SelectContent><SelectItem value="all">كل الأقسام</SelectItem>{LISTING_SECTIONS.filter(s=>!sections||sections.includes(s.value)).map(s=><SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}</SelectContent>
  </Select>;
}
