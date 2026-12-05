import { useState, useEffect, useRef } from "react";
import { supabase } from "@/integrations/supabase/client";
import ProductCard from "./ProductCard";
import { Loader2, TrendingUp } from "lucide-react";

interface Product {
  id: string;
  name: string;
  price: number;
  stock_quantity?: number | null;
  original_price: number | null;
  image_url: string;
  reviews: { rating: number }[];
}

interface BestSellerProduct extends Product {
  sales_count: number;
}

const BestSellers = () => {
  const [products, setProducts] = useState<BestSellerProduct[]>([]);
  const [loading, setLoading] = useState(true);
  const [isVisible, setIsVisible] = useState(false);
  const sectionRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setIsVisible(true);
          observer.disconnect();
        }
      },
      { threshold: 0.05 }
    );

    if (sectionRef.current) {
      observer.observe(sectionRef.current);
    }

    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const fetchBestSellers = async () => {
      try {
        const { data: newProducts } = await supabase
          .from("products")
          .select("id, name, price, currency, original_price, stock_quantity, image_url, shipping_cost, shipping_mode, reviews(rating)")
          .eq("is_active", true).eq("listing_section", "new")
          .order("created_at", { ascending: false })
          .limit(8);

        setProducts((newProducts || []).map(p => ({ ...p, sales_count: 0 })));
      } catch (error) {
        console.error("Error fetching best sellers:", error);
      } finally {
        setLoading(false);
      }
    };

    fetchBestSellers();
  }, []);

  if (loading) return null;
  if (products.length === 0) return null;

  return (
    <section ref={sectionRef} className="py-6 bg-muted/30">
      <div className="container px-4">
        <div className={`flex items-center gap-2 mb-4 transition-all duration-600 ease-[cubic-bezier(0.22,1,0.36,1)] ${isVisible ? 'opacity-100 translate-x-0' : 'opacity-0 translate-x-8'}`}>
          <div className="p-1.5 rounded-lg bg-primary/10">
            <TrendingUp className="h-5 w-5 text-primary" />
          </div>
          <div>
            <h2 className="text-lg md:text-xl font-bold">الأكثر مبيعاً</h2>
            <p className="text-muted-foreground text-xs">المنتجات الأكثر طلباً</p>
          </div>
        </div>
        <div className={`product-grid ${isVisible ? 'stagger-children' : ''}`}>
          {products.map((product, index) => {
            const avgRating = product.reviews?.length
              ? product.reviews.reduce((sum, r) => sum + r.rating, 0) / product.reviews.length
              : 0;
            const discount = product.original_price
              ? Math.round(((product.original_price - product.price) / product.original_price) * 100)
              : undefined;

            return (
              <div
                key={product.id}
                className="hover-lift card-glow"
                style={{ animationDelay: `${index * 80}ms` }}
              >
                <ProductCard
                  id={product.id}
                  stockQuantity={product.stock_quantity}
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
                />
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
};

export default BestSellers;
