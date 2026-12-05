import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { LISTING_SECTIONS } from '@/lib/listingSections';
export default function ListingSectionFilter({ value, onChange }: { value: string; onChange: (value:string)=>void }) {
  return <Select value={value} onValueChange={onChange}>
    <SelectTrigger aria-label="قسم المنتجات" className="w-full min-w-0 sm:w-44"><SelectValue /></SelectTrigger>
    <SelectContent><SelectItem value="all">كل الأقسام</SelectItem>{LISTING_SECTIONS.map(s=><SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}</SelectContent>
  </Select>;
}
