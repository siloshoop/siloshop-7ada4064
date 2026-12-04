import { useQuery } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { formatPrice } from '@/lib/currency';
import { CONDITIONS, LISTING_SECTIONS, listingSection, quoteListingPrice } from '@/lib/listingSections';
interface Props { product: { id: string; listing_section?: unknown; product_condition?: string; listing_governorate?: string | null; wholesale_unit_price?: number | null; wholesale_tiers?: unknown; price: number; currency?: string | null }; quantity: number; variantId?: string | null }
export default function ListingInfo({ product, quantity, variantId }: Props) {
  const section = listingSection(product.listing_section);
  const quote = useQuery({ queryKey: ['listing-quote', product.id, quantity, variantId ?? null], queryFn: () => quoteListingPrice(product.id, quantity, variantId), enabled: section === 'wholesale' && quantity > 0 });
  const tiers = Array.isArray(product.wholesale_tiers) ? product.wholesale_tiers as { min_quantity: number; unit_price: number }[] : [];
  return <div className="space-y-2">
    <div className="flex flex-wrap gap-2">
      <Badge variant="secondary">{LISTING_SECTIONS.find(s => s.value === section)?.label}</Badge>
      {section !== 'new' && <Badge variant="outline">الحالة: {CONDITIONS.find(c => c.value === product.product_condition)?.label ?? product.product_condition}</Badge>}
      {product.listing_governorate && <Badge variant="outline">الموقع: {product.listing_governorate}</Badge>}
    </div>
    {section === 'wholesale' && <div className="rounded-xl border p-3 text-sm space-y-1">
      <p>سعر القطعة الفردي: {formatPrice(product.price, product.currency)}</p>
      <p>سعر الجملة: {formatPrice(Number(product.wholesale_unit_price), product.currency)} للقطعة</p>
      {tiers.map(t => <p key={t.min_quantity}>من {t.min_quantity} قطعة: {formatPrice(t.unit_price, product.currency)} للقطعة</p>)}
      <p className="font-semibold">{quote.isLoading ? 'جارٍ احتساب السعر…' : quote.isError ? 'تعذر احتساب سعر هذه الكمية' : quote.data ? `سعر ${quantity} قطعة: ${formatPrice(quote.data.line_total, product.currency)}` : null}</p>
    </div>}
  </div>;
}
