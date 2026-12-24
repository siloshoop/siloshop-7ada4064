import { useFeatureFlags } from "@/hooks/useFeatureFlags";
import { visibleSection } from "@/lib/storefrontFeatures";
import { listingSection } from "@/lib/listingSections";
import { useEffect, useLayoutEffect, useState, Fragment } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import Navbar from "@/components/Navbar";
import Footer from "@/components/Footer";
import { ProductGridSkeleton } from "@/components/skeletons/ProductSkeletons";
import ProductCard from "@/components/ProductCard";
import { SearchFilters } from "@/components/SearchFilters";
import { Loader2 } from "lucide-react";
import NativeAdBanner from "@/components/NativeAdBanner";
import { Button } from "@/components/ui/button";
interface Product {
  id: string;
  name: string;
  price: number;
  original_price: number | null;
  image_url: string;
  vendor_id: string;
  brand_id: string | null;
  stock_quantity: number | null;
  reviews: { rating: number }[];
}

interface VendorRating {
  vendor_id: string;
  avg_rating: number;
}

const Category = () => {
  const { categoryId } = useParams();
  const [params] = useSearchParams();
  const { flags: storefrontFlags } = useFeatureFlags();
  // A switched-off Used/Wholesale section is not reachable by direct link.
  const section = visibleSection(storefrontFlags, listingSection(params.get("section")));
  const [products, setProducts] = useState<Product[]>([]);
  const [filteredProducts, setFilteredProducts] = useState<Product[]>([]);
  const [vendorRatings, setVendorRatings] = useState<Map<string, number>>(new Map());
  const [salesMap, setSalesMap] = useState<Map<string, number>>(new Map());
  const [categoryName, setCategoryName] = useState("");
  const [loading, setLoading] = useState(true);
  const [visibleCount, setVisibleCount] = useState(24);
  const [filters, setFilters] = useState({
    minPrice: 0,
    maxPrice: 1000000,
    categoryId: "",
    sortBy: "newest",
    minVendorRating: 0,
    brandId: "",
    inStockOnly: false,
    minRating: 0,
  });

  useEffect(() => {
    if (categoryId) {
      fetchCategoryProducts();
    }
  }, [categoryId, section]);

  // Before paint, so a freshly loaded list never flashes "no products" (and the
  // footer) for one frame before the real cards push it down.
  useLayoutEffect(() => {
    applyFilters();
  }, [products, filters, vendorRatings, salesMap]);

  const fetchCategoryProducts = async () => {
    setLoading(true);
    setVisibleCount(24);
    // The heading lookup must not delay the product query.
    void supabase
      .from("categories")
      .select("name_ar")
      .eq("id", categoryId)
      .maybeSingle().then(({ data }) => { if (data) setCategoryName(data.name_ar); });

    // Fetch products
    const { data: productsData } = await supabase
      .from("products")
      .select(`
        id,
        name,
        price,
        currency,
        original_price,
        image_url,
        vendor_id,
        brand_id,
        stock_quantity,
        shipping_cost,
        shipping_mode,
        reviews(rating)
      `)
      .eq("category_id", categoryId)
      .eq("is_active", true).eq("listing_section", section)
      .order("sold_count", { ascending: false })
      .order("created_at", { ascending: false });

    if (productsData) {
      setProducts(productsData as any);
      setLoading(false);
      
      // Fetch vendor ratings
      const vendorIds = [...new Set(productsData.map(p => p.vendor_id))];
      const ratingsRequest = vendorIds.length ? supabase
        .from("vendor_ratings")
        .select("vendor_id, rating")
        .in("vendor_id", vendorIds) : Promise.resolve({ data: [] });
      const productIds = productsData.map(p => p.id);
      const salesRequest = productIds.length ? supabase.from("order_items")
        .select("product_id, quantity").in("product_id", productIds) : Promise.resolve({ data: [] });
      const [{ data: ratingsData }, { data: salesData }] = await Promise.all([ratingsRequest, salesRequest]);
      
      if (ratingsData) {
        const ratingsMap = new Map<string, number[]>();
        ratingsData.forEach(r => {
          if (!ratingsMap.has(r.vendor_id)) {
            ratingsMap.set(r.vendor_id, []);
          }
          ratingsMap.get(r.vendor_id)?.push(r.rating);
        });
        
        const avgRatings = new Map<string, number>();
        ratingsMap.forEach((ratings, vendorId) => {
          avgRatings.set(vendorId, ratings.reduce((a, b) => a + b, 0) / ratings.length);
        });
        setVendorRatings(avgRatings);
      }

      // Fetch sales counts for "best selling" sort
      if (productIds.length > 0) {
        if (salesData) {
          const sMap = new Map<string, number>();
          salesData.forEach((s: any) => {
            sMap.set(s.product_id, (sMap.get(s.product_id) || 0) + (s.quantity || 0));
          });
          setSalesMap(sMap);
        }
      }
    }
    setLoading(false);
  };

  const applyFilters = () => {
    setVisibleCount(24);
    let result = [...products];

    // Price filter
    result = result.filter(p => p.price >= filters.minPrice && p.price <= filters.maxPrice);

    // Vendor rating filter
    if (filters.minVendorRating > 0) {
      result = result.filter(p => {
        const vendorRating = vendorRatings.get(p.vendor_id) || 0;
        return vendorRating >= filters.minVendorRating;
      });
    }

    // Brand filter
    if (filters.brandId) {
      result = result.filter(p => p.brand_id === filters.brandId);
    }

    // Availability filter
    if (filters.inStockOnly) {
      result = result.filter(p => (p.stock_quantity ?? 0) > 0);
    }

    // Product rating filter
    if (filters.minRating > 0) {
      result = result.filter(p => {
        const avg = p.reviews?.length
          ? p.reviews.reduce((s, r) => s + r.rating, 0) / p.reviews.length
          : 0;
        return avg >= filters.minRating;
      });
    }

    // Sort
    switch (filters.sortBy) {
      case "price_asc":
        result.sort((a, b) => a.price - b.price);
        break;
      case "price_desc":
        result.sort((a, b) => b.price - a.price);
        break;
      case "name_asc":
        result.sort((a, b) => a.name.localeCompare(b.name));
        break;
      case "name_desc":
        result.sort((a, b) => b.name.localeCompare(a.name));
        break;
      case "rating_desc": {
        const avgOf = (p: Product) => p.reviews?.length ? p.reviews.reduce((s, r) => s + r.rating, 0) / p.reviews.length : 0;
        result.sort((a, b) => avgOf(b) - avgOf(a));
        break;
      }
      case "best_selling":
        result.sort((a, b) => (salesMap.get(b.id) || 0) - (salesMap.get(a.id) || 0));
        break;
    }

    setFilteredProducts(result);
  };

  if (loading) {
    return (
      <div className="min-h-screen flex flex-col">
        <Navbar />
        <main className="flex-1 container mx-auto px-4 py-8">
          <ProductGridSkeleton count={12} />
        </main>
        <Footer />
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col">
      <Navbar />
      <main className="flex-1 container px-4 py-8">
        <div className="mb-8 flex min-w-0 flex-col items-start gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <h1 className="mb-2 min-w-0 text-2xl font-bold leading-tight sm:text-3xl">{categoryName || "الفئة"}</h1>
            <p className="text-muted-foreground">
              {filteredProducts.length} من {products.length} منتج
            </p>
          </div>
          <SearchFilters
            onFilterChange={(f) => setFilters((prev) => ({ ...prev, ...f }))}
          />
        </div>

        <NativeAdBanner placement="category" className="mb-8 !px-0" />

        {filteredProducts.length === 0 ? (
          <div className="text-center py-12">
            <p className="text-muted-foreground text-lg">
              {products.length === 0
                ? "لا توجد منتجات متاحة في هذه الفئة."
                : "لا توجد منتجات مطابقة للفلاتر"}
            </p>
          </div>
        ) : (
          <>
            <div className="product-grid">
              {filteredProducts.slice(0, visibleCount).map((product, index) => {
                const avgRating = product.reviews?.length > 0
                  ? product.reviews.reduce((sum, r) => sum + r.rating, 0) / product.reviews.length
                  : 4;
                const discount = product.original_price
                  ? Math.round(((product.original_price - product.price) / product.original_price) * 100)
                  : undefined;
                return (
                  <Fragment key={product.id}>
                    <ProductCard
                      id={product.id}
                      vendorId={product.vendor_id}
                      name={product.name}
                      price={product.price}
                      currency={(product as any).currency}
                      originalPrice={product.original_price || undefined}
                      image={product.image_url}
                      rating={avgRating}
                      reviews={product.reviews?.length || 0}
                      discount={discount}
                      shippingCost={(product as any).shipping_cost ?? 0}
                      shippingMode={(product as any).shipping_mode}
                      stockQuantity={product.stock_quantity}
                    />
                  </Fragment>
                );
              })}
            </div>
            {visibleCount < filteredProducts.length && <div className="flex justify-center py-6">
              <Button variant="outline" onClick={() => setVisibleCount((count) => count + 24)}>عرض المزيد</Button>
            </div>}
          </>
        )}
      </main>
      <Footer />
    </div>
  );
};

export default Category;

