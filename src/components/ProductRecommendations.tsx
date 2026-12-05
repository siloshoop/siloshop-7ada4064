import { useState, useEffect, useRef } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import ProductCard from "./ProductCard";
import { Loader2, Sparkles } from "lucide-react";
import { useScrollAnimation } from "@/hooks/useScrollAnimation";

interface Product {
  id: string;
  name: string;
  price: number;
  stock_quantity?: number | null;
  original_price: number | null;
  image_url: string;
  category_id: string | null;
  reviews: { rating: number }[];
}

const ProductRecommendations = () => {
  const { user } = useAuth();
  const userId = user?.id;
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const isVisible = true;

  useEffect(() => {
    const fetchRecommendations = async () => {
      try {
        let categoryIds: string[] = [];
        let viewedProductIds: { product_id: string }[] = [];
        
        if (userId) {
          // Get categories from user's recently viewed products
          const [recentResult, favoritesResult, ordersResult, viewedIdsResult] = await Promise.all([supabase
            .from("recently_viewed")
            .select("products(category_id)")
            .eq("user_id", userId)
            .order("viewed_at", { ascending: false })
            .limit(10), supabase.from("favorites").select("products(category_id)").eq("user_id", userId).limit(10),
            supabase.from("orders").select("order_items(products(category_id))").eq("customer_id", userId).limit(5),
            supabase.from("recently_viewed").select("product_id").eq("user_id", userId)]);
          const recentViewed = recentResult.data;
          const favorites = favoritesResult.data;
          const orders = ordersResult.data;
          viewedProductIds = viewedIdsResult.data ?? [];
          const viewedCategories = (recentViewed || [])
            .map(item => (item.products as any)?.category_id)
            .filter(Boolean);

          // Get categories from user's favorites
          const favoriteCategories = (favorites || [])
            .map(item => (item.products as any)?.category_id)
            .filter(Boolean);

          // Get categories from user's orders
          const orderCategories = (orders || [])
            .flatMap(order => (order.order_items || []))
            .map(item => (item.products as any)?.category_id)
            .filter(Boolean);

          // Combine all categories and get unique ones
          categoryIds = [...new Set([...viewedCategories, ...favoriteCategories, ...orderCategories])];
        }

        let query = supabase
          .from("products")
          .select("id, name, price, currency, original_price, stock_quantity, image_url, category_id, shipping_cost, shipping_mode, reviews(rating)")
          .eq("is_active", true).eq("listing_section", "new");

        if (categoryIds.length > 0) {
          // Get products from preferred categories, excluding already viewed
          const excludeIds = (viewedProductIds || []).map(v => v.product_id);

          query = query.in("category_id", categoryIds);
          
          if (excludeIds.length > 0) {
            query = query.not("id", "in", `(${excludeIds.join(",")})`);
          }
        }

        const { data: recommendedProducts } = await query
          .order("created_at", { ascending: false })
          .gt("stock_quantity", 0).limit(8);

        // If not enough products, fill with popular products
        if (categoryIds.length > 0 && (recommendedProducts || []).length < 4) {
          const { data: popularProducts } = await supabase
            .from("products")
            .select("id, name, price, currency, original_price, stock_quantity, image_url, category_id, shipping_cost, shipping_mode, reviews(rating)")
            .eq("is_active", true).eq("listing_section", "new")
            .order("created_at", { ascending: false })
            .gt("stock_quantity", 0).limit(8);

          setProducts(popularProducts || []);
        } else {
          setProducts(recommendedProducts || []);
        }
      } catch (error) {
        console.error("Error fetching recommendations:", error);
      } finally {
        setLoading(false);
      }
    };

    fetchRecommendations();
  }, [userId]);

  // Return null while loading to prevent gap
  if (loading) {
    return null;
  }

  if (products.length === 0) {
    return null;
  }

  return (
    <section 
      className="py-6"
    >
      <div className="container px-4">
        <div className={`flex items-center gap-2 mb-4 transition-all duration-700 ${isVisible ? 'opacity-100 translate-x-0' : 'opacity-0 translate-x-8'}`}>
          <div className="p-1.5 rounded-lg bg-accent/20">
            <Sparkles className="h-5 w-5 text-accent" />
          </div>
          <div>
            <h2 className="text-lg md:text-xl font-bold">موصى به لك</h2>
            <p className="text-muted-foreground text-xs">منتجات مختارة بناءً على اهتماماتك</p>
          </div>
        </div>
        <div className="product-grid">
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
                className={`transition-all duration-500 hover-lift card-glow ${isVisible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-12'}`}
                style={{ transitionDelay: `${100 + index * 75}ms` }}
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

export default ProductRecommendations;
