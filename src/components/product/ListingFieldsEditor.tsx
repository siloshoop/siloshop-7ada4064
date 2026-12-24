import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { LISTING_SECTIONS, CONDITIONS, type ListingFields, type ListingSection } from '@/lib/listingSections';
import { SYRIAN_GOVERNORATES } from '@/lib/syrianGovernorates';
import { currencySymbol } from '@/lib/currency';
import { Plus, Trash2 } from 'lucide-react';
export default function ListingFieldsEditor({ value, onChange, currency, sections, showSection = true }: { value: ListingFields; onChange: (v: ListingFields) => void; currency: string; /** Sections offered; omitted = all (owner forms). */ sections?: readonly ListingSection[]; /** Hide the section picker: the owner's storefront switches decide it. */ showSection?: boolean }) {
  const set = (patch: Partial<ListingFields>) => onChange({ ...value, ...patch });
  return <div className="space-y-4 border-b pb-4">
    <div className="grid gap-4 sm:grid-cols-2">
      {showSection && <div className="space-y-2"><Label>قسم المنتج</Label><Select value={value.listing_section} onValueChange={v=>set({listing_section:v as ListingSection,product_condition:v==='used'?'good':'new'})}>
        <SelectTrigger aria-label="قسم المنتج"><SelectValue /></SelectTrigger><SelectContent>{LISTING_SECTIONS.filter(s=>!sections||sections.includes(s.value)).map(s=><SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}</SelectContent>
      </Select></div>}
      <div className="space-y-2"><Label>حالة المنتج</Label><Select value={value.product_condition} disabled={value.listing_section==='new'} onValueChange={v=>set({product_condition:v})}>
        <SelectTrigger aria-label="حالة المنتج"><SelectValue /></SelectTrigger><SelectContent>{CONDITIONS.filter(c=>value.listing_section!=='used'||c.value!=='new').map(c=><SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>)}</SelectContent>
      </Select></div>
      <div className="space-y-2"><Label>موقع المنتج</Label><Select value={value.listing_governorate||'__none__'} onValueChange={v=>set({listing_governorate:v==='__none__'?'':v})}>
        <SelectTrigger aria-label="موقع المنتج"><SelectValue placeholder="المحافظة" /></SelectTrigger><SelectContent><SelectItem value="__none__">غير محدد</SelectItem>{SYRIAN_GOVERNORATES.map(g=><SelectItem key={g} value={g}>{g}</SelectItem>)}</SelectContent>
      </Select></div>
    </div>
    {value.listing_section==='wholesale'&&<div className="space-y-3">
      <div className="space-y-2"><Label htmlFor="wholesale-price">سعر الجملة للقطعة ({currencySymbol(currency)})</Label><Input id="wholesale-price" type="number" inputMode="decimal" min="0.01" step="0.01" value={value.wholesale_unit_price} onChange={e=>set({wholesale_unit_price:e.target.value})}/></div>
      <Label>أسعار حسب الكمية</Label>
      {value.wholesale_tiers.map((t,i)=><div key={i} className="grid min-w-0 grid-cols-[1fr_1fr_auto] gap-2">
        <Input type="number" min="1" step="1" aria-label={`الكمية للشريحة ${i+1}`} placeholder="من كمية" value={t.min_quantity} onChange={e=>set({wholesale_tiers:value.wholesale_tiers.map((r,j)=>j===i?{...r,min_quantity:e.target.value}:r)})}/>
        <Input type="number" min="0.01" step="0.01" aria-label={`سعر القطعة للشريحة ${i+1}`} placeholder="سعر القطعة" value={t.unit_price} onChange={e=>set({wholesale_tiers:value.wholesale_tiers.map((r,j)=>j===i?{...r,unit_price:e.target.value}:r)})}/>
        <Button type="button" variant="ghost" size="icon" aria-label="حذف شريحة" onClick={()=>set({wholesale_tiers:value.wholesale_tiers.filter((_,j)=>j!==i)})}><Trash2 className="h-4 w-4"/></Button>
      </div>)}
      <Button type="button" variant="outline" disabled={value.wholesale_tiers.length>=30} onClick={()=>set({wholesale_tiers:[...value.wholesale_tiers,{min_quantity:'',unit_price:''}]})}><Plus className="me-2 h-4 w-4"/>إضافة سعر حسب الكمية</Button>
    </div>}
  </div>;
}
