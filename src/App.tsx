import { Suspense, useEffect, useRef, type ReactNode } from "react";
import { lazyWithRetry as lazy } from "@/lib/lazyWithRetry";
import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Routes, Route, useLocation, Navigate } from "react-router-dom";
import { ThemeProvider } from "next-themes";
import { FlyToCartProvider } from "@/components/FlyToCart";
import { AuthProvider } from "@/hooks/useAuth";
import { supabase } from "@/integrations/supabase/client";
import { ACTIVATION_CHANNEL } from "@/lib/activationSync";
// Homepage stays eager (visibility-first per project error-isolation memory).
import Index from "./pages/Index";
import NotFound from "./pages/NotFound";
import PageScrollReset from "@/components/PageScrollReset";
import RouteCanonical from "@/components/RouteCanonical";
import PushRegistrar from "@/components/PushRegistrar";
import RouteErrorBoundary from "@/components/RouteErrorBoundary";

// Lazy-loaded routes. Each becomes its own async chunk.
const Auth = lazy(() => import("./pages/Auth"));
const Dashboard = lazy(() => import("./pages/Dashboard"));
const AddProduct = lazy(() => import("./pages/AddProduct"));
const EditProduct = lazy(() => import("./pages/EditProduct"));
const Favorites = lazy(() => import("./pages/Favorites"));
const SharedFavorites = lazy(() => import("./pages/SharedFavorites"));
const ManageCoupons = lazy(() => import("./pages/ManageCoupons"));
const ManageSubcategories = lazy(() => import("./pages/ManageSubcategories"));
const TrackOrder = lazy(() => import("./pages/TrackOrder"));
const Checkout = lazy(() => import("./pages/Checkout"));
const Category = lazy(() => import("./pages/Category"));
const Categories = lazy(() => import("./pages/Categories"));
const Cart = lazy(() => import("./pages/Cart"));
const Orders = lazy(() => import("./pages/Orders"));
const Product = lazy(() => import("./pages/Product"));
const Chat = lazy(() => import("./pages/Chat"));
const Statistics = lazy(() => import("./pages/Statistics"));
const InstallPWA = lazy(() => import("./pages/InstallPWA"));
const Compare = lazy(() => import("./pages/Compare"));
const Contact = lazy(() => import("./pages/Contact"));
const FAQ = lazy(() => import("./pages/FAQ"));
const Shipping = lazy(() => import("./pages/Shipping"));
const About = lazy(() => import("./pages/About"));
const Blog = lazy(() => import("./pages/Blog"));
const BlogPost = lazy(() => import("./pages/BlogPost"));
const Careers = lazy(() => import("./pages/Careers"));
const Partners = lazy(() => import("./pages/Partners"));
const VendorOrders = lazy(() => import("./pages/VendorOrders"));
const VendorRatings = lazy(() => import("./pages/VendorRatings"));
const Store = lazy(() => import("./pages/Store"));
const Subcategory = lazy(() => import("./pages/Subcategory"));
const ManageDeals = lazy(() => import("./pages/ManageDeals"));
const SearchPage = lazy(() => import("./pages/Search"));
const TurkishProducts = lazy(() => import("./pages/TurkishProducts"));
const Notifications = lazy(() => import("./pages/Notifications"));
const NotificationSettings = lazy(() => import("./pages/NotificationSettings"));
const FollowedBrands = lazy(() => import("./pages/FollowedBrands"));
const FollowedStores = lazy(() => import("./pages/FollowedStores"));
const ManageAnnouncements = lazy(() => import("./pages/ManageAnnouncements"));
const ManageUsers = lazy(() => import("./pages/ManageUsers"));
const ActivityLogs = lazy(() => import("./pages/ActivityLogs"));
const ShowroomManagement = lazy(() => import("./pages/admin/ShowroomManagement"));
const ShowroomAuditLog = lazy(() => import("./pages/admin/ShowroomAuditLog"));
const ForgotPassword = lazy(() => import("./pages/ForgotPassword"));
const ResetPassword = lazy(() => import("./pages/ResetPassword"));
const PasswordChanged = lazy(() => import("./pages/PasswordChanged"));
const Addresses = lazy(() => import("./pages/Addresses"));
const OrderDetails = lazy(() => import("./pages/OrderDetails"));
const Pricing = lazy(() => import("./pages/Pricing"));
const VerifyEmail = lazy(() => import("./pages/VerifyEmail"));
const Messages = lazy(() => import("./pages/Messages"));
const Settings = lazy(() => import("./pages/Settings"));
const Profile = lazy(() => import("./pages/Profile"));
const SellerApplication = lazy(() => import("./pages/SellerApplication"));
const SellerManagement = lazy(() => import("./pages/admin/SellerManagement"));
const PlatformProducts = lazy(() => import("./pages/admin/PlatformProducts"));
const Reports = lazy(() => import("./pages/admin/Reports"));
const AdminOrders = lazy(() => import("./pages/admin/AdminOrders"));
const ChatModeration = lazy(() => import("./pages/admin/ChatModeration"));
const AdminAnalytics = lazy(() => import("./pages/admin/Analytics"));
const AdminHome = lazy(() => import("./pages/admin/AdminHome"));
const AdminUsers = lazy(() => import("./pages/admin/AdminUsers"));
const ProductModeration = lazy(() => import("./pages/admin/ProductModeration"));
const ManageCategoriesAdmin = lazy(() => import("./pages/admin/ManageCategories"));
const ManageBrands = lazy(() => import("./pages/admin/ManageBrands"));
const AdminAttributes = lazy(() => import("./pages/admin/AdminAttributes"));
const ManageBanners = lazy(() => import("./pages/admin/ManageBanners"));
const AdManagement = lazy(() => import("./pages/admin/AdManagement"));
const ManagePartners = lazy(() => import("./pages/admin/ManagePartners"));
const AdminNotifications = lazy(() => import("./pages/admin/AdminNotifications"));
const AdminRevenue = lazy(() => import("./pages/admin/Revenue"));
const FeatureFlagsPage = lazy(() => import("./pages/admin/FeatureFlagsPage"));
const StorefrontFeatures = lazy(() => import("./pages/admin/StorefrontFeatures"));
const ShamCashSettings = lazy(() => import("./pages/admin/ShamCashSettings"));
const ShamCashPayments = lazy(() => import("./pages/admin/ShamCashPayments"));
const SupplierMonitor = lazy(() => import("./pages/admin/SupplierMonitor"));
const ShamCashPayment = lazy(() => import("./pages/ShamCashPayment"));
const AdminPayments = lazy(() => import("./pages/admin/AdminPayments"));
const AdminStores = lazy(() => import("./pages/admin/AdminStores"));
const AdminRoles = lazy(() => import("./pages/admin/AdminRoles"));
const AdminAuditLog = lazy(() => import("./pages/admin/AdminAuditLog"));
const AdminUserDetail = lazy(() => import("./pages/admin/AdminUserDetail"));
const AdminReviews = lazy(() => import("./pages/admin/AdminReviews"));
const AdminCoupons = lazy(() => import("./pages/admin/AdminCoupons"));
const AdminInventory = lazy(() => import("./pages/admin/AdminInventory"));
const AdminContent = lazy(() => import("./pages/admin/AdminContent"));
const AdminSettings = lazy(() => import("./pages/admin/AdminSettings"));
const AdminPickupCenters = lazy(() => import("./pages/admin/PickupCenters"));

const ContentPage = lazy(() => import("./pages/ContentPage"));
const Privacy = lazy(() => import("./pages/Privacy"));
const DeleteAccount = lazy(() => import("./pages/DeleteAccount"));
const Terms = lazy(() => import("./pages/Terms"));
const GuestTrack = lazy(() => import("./pages/GuestTrack"));
import RequireRole from "@/components/RequireRole";
const RequireApprovedSeller = lazy(() => import("@/components/seller/RequireApprovedSeller"));
const SellerHome = lazy(() => import("./pages/seller/SellerHome"));
const SellerProducts = lazy(() => import("./pages/seller/SellerProducts"));
const SellerInventory = lazy(() => import("./pages/seller/SellerInventory"));
const SellerStockLog = lazy(() => import("./pages/seller/SellerStockLog"));
const SellerPerformance = lazy(() => import("./pages/seller/SellerPerformance"));
const SellerCustomers = lazy(() => import("./pages/seller/SellerCustomers"));
const SellerReviews = lazy(() => import("./pages/seller/SellerReviews"));
const SellerReports = lazy(() => import("./pages/seller/SellerReports"));
const SellerViolations = lazy(() => import("./pages/seller/SellerViolations"));
const SellerStore = lazy(() => import("./pages/seller/SellerStore"));
const SellerAnalytics = lazy(() => import("./pages/seller/SellerAnalytics"));
const AdminSellerViolations = lazy(() => import("./pages/admin/SellerViolations"));

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Fewer duplicate backend requests while navigating; data still refetches
      // on mount after it goes stale.
      staleTime: 60_000,
      gcTime: 5 * 60_000,
      refetchOnWindowFocus: false,
      retry: 1,
    },
  },
});

const RouteFallback = () => (
  <div className="flex min-h-[60vh] items-center justify-center" role="status" aria-busy="true">
    <div className="h-10 w-10 animate-spin rounded-full border-2 border-primary border-t-transparent" />
  </div>
);

const ACTIVATION_TABLES = [
  "brands", "native_ads", "announcements", "products", "categories",
  "subcategories", "daily_deals", "faq_items", "pickup_centers",
] as const;

const PublicActivationSync = ({ children }: { children: ReactNode }) => {
  const { pathname } = useLocation();
  const pathnameRef = useRef(pathname);
  pathnameRef.current = pathname;

  useEffect(() => {
    // Refresh cached data only — never remount the routed tree, which would wipe
    // form inputs, open dialogs and pagination for shoppers mid-session.
    const refresh = () => {
      const current = pathnameRef.current;
      if (current.startsWith("/admin") || current.startsWith("/dashboard") || current.startsWith("/seller")) return;
      void queryClient.invalidateQueries();
      window.dispatchEvent(new CustomEvent("activation-changed"));
    };

    const channel = supabase
      .channel(ACTIVATION_CHANNEL)
      .on("broadcast", { event: "changed" }, refresh);
    ACTIVATION_TABLES.forEach((table) => {
      if (table === "categories") {
        channel.on("postgres_changes", { event: "*", schema: "public", table }, refresh);
        return;
      }
      channel.on("postgres_changes", { event: "UPDATE", schema: "public", table }, (payload) => {
        const oldRow = payload.old as { is_active?: boolean };
        const newRow = payload.new as { is_active?: boolean };
        if (oldRow.is_active !== newRow.is_active) refresh();
      });
    });
    channel.subscribe();

    const stockChannel = supabase.channel("stock-availability-sync")
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "products" }, () => {
        window.dispatchEvent(new Event("stock-updated"));
        window.dispatchEvent(new Event("cart-updated"));
        window.dispatchEvent(new Event("favorites-updated"));
      })
      .on("postgres_changes", { event: "DELETE", schema: "public", table: "products" }, (payload) => {
        window.dispatchEvent(new CustomEvent("product-deleted", { detail: { id: payload.old.id } }));
        window.dispatchEvent(new Event("stock-updated"));
        window.dispatchEvent(new Event("cart-updated"));
        window.dispatchEvent(new Event("favorites-updated"));
        refresh();
      }).subscribe();

    return () => {
      void supabase.removeChannel(channel);
      void supabase.removeChannel(stockChannel);
    };
  }, []);

  return <>{children}</>;
};

const App = () => (
  <ThemeProvider attribute="class" defaultTheme="system" enableSystem>
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <TooltipProvider>
          <FlyToCartProvider>
          <Toaster />
          <Sonner />
          <BrowserRouter>
          <PageScrollReset />
          <RouteCanonical />
          <PushRegistrar />
          <PublicActivationSync>
          <RouteErrorBoundary>
          <Suspense fallback={<RouteFallback />}>
          <Routes>
            <Route path="/" element={<Index />} />
            <Route path="/search" element={<SearchPage />} />
            <Route path="/turkish-products" element={<TurkishProducts />} />
            <Route path="/auth" element={<Auth />} />
            <Route path="/verify-email" element={<VerifyEmail />} />
            <Route path="/dashboard" element={<Dashboard />} />
            <Route path="/dashboard/add-product" element={<RequireApprovedSeller><AddProduct /></RequireApprovedSeller>} />
            <Route path="/dashboard/edit-product/:id" element={<RequireApprovedSeller><EditProduct /></RequireApprovedSeller>} />
            <Route path="/dashboard/coupons" element={<RequireApprovedSeller><ManageCoupons /></RequireApprovedSeller>} />
            <Route path="/dashboard/subcategories" element={<Navigate to="/admin/subcategories" replace />} />
            <Route path="/admin/subcategories" element={<RequireRole role="super_admin"><ManageSubcategories /></RequireRole>} />
            <Route path="/dashboard/statistics" element={<RequireApprovedSeller><Statistics /></RequireApprovedSeller>} />
            <Route path="/dashboard/orders" element={<RequireApprovedSeller><VendorOrders /></RequireApprovedSeller>} />
            <Route path="/dashboard/deals" element={<RequireApprovedSeller><ManageDeals /></RequireApprovedSeller>} />
            <Route path="/dashboard/announcements" element={<RequireRole role={["vendor","admin"]}><ManageAnnouncements /></RequireRole>} />
            <Route path="/dashboard/users" element={<RequireRole role="admin"><ManageUsers /></RequireRole>} />
            <Route path="/dashboard/activity-logs" element={<RequireRole role="admin"><ActivityLogs /></RequireRole>} />
            <Route path="/dashboard/showroom" element={<RequireRole role="super_admin"><ShowroomManagement /></RequireRole>} />
            <Route path="/dashboard/showroom/audit" element={<RequireRole role={["admin","super_admin"]}><ShowroomAuditLog /></RequireRole>} />
            <Route path="/dashboard/sellers" element={<RequireRole role="moderator"><SellerManagement /></RequireRole>} />
            <Route path="/dashboard/platform-products" element={<RequireRole role="super_admin"><PlatformProducts /></RequireRole>} />
            <Route path="/dashboard/reports" element={<RequireRole role="super_admin"><Reports /></RequireRole>} />
            <Route path="/dashboard/admin-orders" element={<RequireRole role="super_admin"><AdminOrders /></RequireRole>} />
            <Route path="/dashboard/chat-moderation" element={<RequireRole role="admin"><ChatModeration /></RequireRole>} />
            <Route path="/dashboard/analytics" element={<RequireRole role="super_admin"><AdminAnalytics /></RequireRole>} />
            {/* Unified admin console */}
            <Route path="/admin" element={<RequireRole role="super_admin"><AdminHome /></RequireRole>} />
            <Route path="/admin/buyers" element={<RequireRole role="moderator"><AdminUsers mode="buyers" /></RequireRole>} />
            <Route path="/admin/sellers" element={<RequireRole role="moderator"><AdminUsers mode="sellers" /></RequireRole>} />
            <Route path="/admin/seller-applications" element={<RequireRole role="moderator"><SellerManagement /></RequireRole>} />
            <Route path="/admin/products" element={<RequireRole role="moderator"><ProductModeration /></RequireRole>} />
            <Route path="/admin/orders" element={<RequireRole role="super_admin"><AdminOrders /></RequireRole>} />
            <Route path="/admin/categories" element={<RequireRole role="super_admin"><ManageCategoriesAdmin /></RequireRole>} />
            <Route path="/admin/brands" element={<RequireRole role="admin"><ManageBrands /></RequireRole>} />
            <Route path="/admin/attributes" element={<RequireRole role="admin"><AdminAttributes /></RequireRole>} />
            <Route path="/admin/homepage" element={<RequireRole role={["admin","super_admin"]}><ShowroomManagement /></RequireRole>} />
            <Route path="/admin/ads" element={<RequireRole role="super_admin"><AdManagement /></RequireRole>} />
            <Route path="/admin/banners" element={<RequireRole role="moderator"><ManageBanners /></RequireRole>} />
            <Route path="/admin/partners" element={<RequireRole role="admin"><ManagePartners /></RequireRole>} />
            <Route path="/admin/reports" element={<RequireRole role="super_admin"><Reports /></RequireRole>} />
            <Route path="/admin/violations" element={<RequireRole role="admin"><AdminSellerViolations /></RequireRole>} />
            <Route path="/admin/chats" element={<RequireRole role="admin"><ChatModeration /></RequireRole>} />
            <Route path="/admin/notifications" element={<RequireRole role="admin"><AdminNotifications /></RequireRole>} />
            <Route path="/admin/statistics" element={<RequireRole role="super_admin"><AdminAnalytics /></RequireRole>} />
            <Route path="/admin/revenue" element={<RequireRole role="super_admin"><AdminRevenue /></RequireRole>} />
            <Route path="/admin/activity" element={<RequireRole role="admin"><ActivityLogs /></RequireRole>} />
            <Route path="/admin/features" element={<RequireRole role="super_admin"><FeatureFlagsPage /></RequireRole>} />
            <Route path="/admin/storefront-features" element={<RequireRole role="super_admin"><StorefrontFeatures /></RequireRole>} />
            <Route path="/admin/platform-products" element={<RequireRole role="super_admin"><PlatformProducts /></RequireRole>} />
            <Route path="/admin/platform-products/new" element={<RequireRole role="super_admin"><AddProduct platform /></RequireRole>} />
            <Route path="/admin/platform-products/:id/edit" element={<RequireRole role="super_admin"><EditProduct platform /></RequireRole>} />
            <Route path="/admin/sham-cash" element={<RequireRole role="super_admin"><ShamCashSettings /></RequireRole>} />
            <Route path="/admin/sham-cash-payments" element={<RequireRole role="super_admin"><ShamCashPayments /></RequireRole>} />
            <Route path="/admin/supplier-monitor" element={<RequireRole role="super_admin"><SupplierMonitor /></RequireRole>} />
            <Route path="/admin/users/:id" element={<RequireRole role="moderator"><AdminUserDetail /></RequireRole>} />
            <Route path="/admin/stores" element={<RequireRole role="moderator"><AdminStores /></RequireRole>} />
            <Route path="/admin/payments" element={<RequireRole role="super_admin"><AdminPayments /></RequireRole>} />
            <Route path="/admin/announcements" element={<RequireRole role="admin"><ManageAnnouncements /></RequireRole>} />
            <Route path="/admin/audit" element={<RequireRole role="admin"><AdminAuditLog /></RequireRole>} />
            <Route path="/admin/roles" element={<RequireRole role="super_admin"><AdminRoles /></RequireRole>} />
            <Route path="/admin/reviews" element={<RequireRole role="admin"><AdminReviews /></RequireRole>} />
            <Route path="/admin/coupons" element={<RequireRole role="super_admin"><AdminCoupons /></RequireRole>} />
            <Route path="/admin/inventory" element={<RequireRole role="admin"><AdminInventory /></RequireRole>} />
            <Route path="/admin/content" element={<RequireRole role="admin"><AdminContent /></RequireRole>} />
            <Route path="/admin/settings" element={<RequireRole role={["admin","super_admin"]}><AdminSettings /></RequireRole>} />
            <Route path="/admin/pickup-centers" element={<RequireRole role={["admin","super_admin"]}><AdminPickupCenters /></RequireRole>} />

            <Route path="/p/:slug" element={<ContentPage />} />
            <Route path="/seller/application" element={<SellerApplication />} />
            {/* Seller console (selling only, approved sellers) */}
            <Route path="/seller" element={<RequireApprovedSeller><SellerHome /></RequireApprovedSeller>} />
            <Route path="/seller/products" element={<RequireApprovedSeller><SellerProducts /></RequireApprovedSeller>} />
            <Route path="/seller/inventory" element={<RequireApprovedSeller><SellerInventory /></RequireApprovedSeller>} />
            <Route path="/seller/stock-log" element={<RequireApprovedSeller><SellerStockLog /></RequireApprovedSeller>} />
            <Route path="/seller/performance" element={<RequireApprovedSeller><SellerPerformance /></RequireApprovedSeller>} />
            <Route path="/seller/customers" element={<RequireApprovedSeller><SellerCustomers /></RequireApprovedSeller>} />
            <Route path="/seller/reviews" element={<RequireApprovedSeller><SellerReviews /></RequireApprovedSeller>} />
            <Route path="/seller/reports" element={<RequireApprovedSeller><SellerReports /></RequireApprovedSeller>} />
            <Route path="/seller/violations" element={<RequireApprovedSeller><SellerViolations /></RequireApprovedSeller>} />
            <Route path="/seller/wallet" element={<Navigate to="/seller" replace />} />
            <Route path="/seller/store" element={<RequireApprovedSeller><SellerStore /></RequireApprovedSeller>} />
            <Route path="/seller/analytics" element={<RequireApprovedSeller><SellerAnalytics /></RequireApprovedSeller>} />
            <Route path="/favorites" element={<Favorites />} />
            <Route path="/shared-favorites" element={<SharedFavorites />} />
            <Route path="/category/:categoryId" element={<Category />} />
            <Route path="/categories" element={<Categories />} />
            <Route path="/subcategory/:categoryId/:subcategoryId" element={<Subcategory />} />
            <Route path="/cart" element={<Cart />} />
            <Route path="/checkout" element={<Checkout />} />
            <Route path="/orders" element={<Orders />} />
            <Route path="/orders/track/:id" element={<TrackOrder />} />
            <Route path="/track" element={<GuestTrack />} />
            <Route path="/orders/:id" element={<OrderDetails />} />
            <Route path="/orders/:id/sham-cash" element={<ShamCashPayment />} />
            <Route path="/account/addresses" element={<Addresses />} />
            <Route path="/product/:id" element={<Product />} />
            <Route path="/product/:id/preview" element={<RequireRole role={["vendor", "moderator"]}><Product preview /></RequireRole>} />
            <Route path="/compare" element={<Compare />} />
            <Route path="/contact" element={<Contact />} />
            <Route path="/faq" element={<FAQ />} />
            <Route path="/pricing" element={<Pricing />} />
            <Route path="/privacy" element={<Privacy />} />
            <Route path="/delete-account" element={<DeleteAccount />} />
            <Route path="/terms" element={<Terms />} />
            <Route path="/shipping" element={<Shipping />} />
            <Route path="/about" element={<About />} />
            <Route path="/blog" element={<Blog />} />
            <Route path="/blog/:slug" element={<BlogPost />} />
            <Route path="/careers" element={<Careers />} />
            <Route path="/partners" element={<Partners />} />
            <Route path="/chat/:vendorId" element={<Chat />} />
            <Route path="/messages" element={<Messages />} />
            <Route path="/settings" element={<Settings />} />
            <Route path="/profile" element={<Profile />} />
            <Route path="/vendor/:vendorId/ratings" element={<VendorRatings />} />
            <Route path="/store/:vendorId" element={<Store />} />
            <Route path="/install" element={<InstallPWA />} />
            <Route path="/notifications" element={<Notifications />} />
            <Route path="/notifications/settings" element={<NotificationSettings />} />
            <Route path="/followed-brands" element={<FollowedBrands />} />
            <Route path="/followed-stores" element={<FollowedStores />} />
            <Route path="/forgot-password" element={<ForgotPassword />} />
            <Route path="/reset-password" element={<ResetPassword />} />
            <Route path="/password-changed" element={<PasswordChanged />} />
            {/* ADD ALL CUSTOM ROUTES ABOVE THE CATCH-ALL "*" ROUTE */}
            <Route path="*" element={<NotFound />} />
          </Routes>
          </Suspense>
          </RouteErrorBoundary>
          </PublicActivationSync>
          </BrowserRouter>
          </FlyToCartProvider>
        </TooltipProvider>
      </AuthProvider>
    </QueryClientProvider>
  </ThemeProvider>
);

export default App;