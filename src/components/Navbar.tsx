import ListingSectionNav from "@/components/ListingSectionNav";
import { useFeatureFlags } from "@/hooks/useFeatureFlags";
import { enabledSections } from "@/lib/storefrontFeatures";
import { ShoppingCart, Bell, Menu, Heart, User, LogOut, LayoutDashboard, SlidersHorizontal, Gift, Scale, MessageCircle } from "lucide-react";
import { useFlyToCart } from "@/components/FlyToCart";
import { Button } from "@/components/ui/button";
import SearchAutocomplete from "@/components/search/SearchAutocomplete";
import { NotificationsDropdown } from "@/components/NotificationsDropdown";
import { ThemeToggle } from "@/components/ThemeToggle";
import PushNotificationManager from "@/components/PushNotificationManager";
import { useLocation, useNavigate } from "react-router-dom";
import { NavLink } from "@/components/NavLink";
import { useAuth } from "@/hooks/useAuth";
import { supabase } from "@/integrations/supabase/client";
import { useState, useEffect } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { Badge } from "@/components/ui/badge";
import { useCompareProducts } from "@/hooks/useCompareProducts";
import MegaMenu from "@/components/MegaMenu";
import CategoryDrawerList from "@/components/CategoryDrawerList";
import BrandLogo from "@/components/BrandLogo";
import { useCartCount } from "@/hooks/useCartCount";

const Navbar = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { user, signOut, loading } = useAuth();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const { flags: featureFlags } = useFeatureFlags();
  const sectionsOn = enabledSections(featureFlags);
  const { compareProducts, compareCount } = useCompareProducts();
  const { cartRef } = useFlyToCart();
  const { count: cartCount, bounce: cartBounce } = useCartCount(user?.id);
  return (
    <header data-testid="site-header" className="safe-area-top safe-area-x sticky top-0 z-50 w-full border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60">
      <div className="container grid min-w-0 grid-cols-[1fr_auto_1fr] items-center gap-x-1 gap-y-1 px-2 py-1 sm:px-4 md:flex md:h-16 md:flex-nowrap md:justify-between md:gap-4 md:py-0">
        {/* Right side - Icons */}
        <div className="contents md:flex md:min-w-0 md:items-center md:justify-start md:gap-2">
          <div className="hidden md:block"><ThemeToggle /></div>
          <div data-testid="header-cart-notifications" className="col-start-1 row-start-1 flex w-full min-w-0 items-center justify-around md:contents">
          <Button
            variant="ghost"
            size="icon"
            className="inline-flex h-9 w-9 md:hidden"
            aria-label="الفئات"
            onClick={() => setMobileMenuOpen(true)}
          >
            <Menu className="h-5 w-5" />
          </Button>
          <Button 
            variant="ghost" 
            size="icon" 
            className="relative hidden h-9 w-9 md:inline-flex md:h-10 md:w-10"
            aria-label="السلة"
            onClick={() => navigate("/cart")}
            ref={(el: HTMLButtonElement | null) => { (cartRef as React.MutableRefObject<HTMLElement | null>).current = el; }}
          >
            <ShoppingCart className="h-5 w-5" />
            {cartCount > 0 && (
              <Badge className={`absolute -top-1 -right-1 h-5 min-w-5 px-1 flex items-center justify-center text-xs bg-primary transition-transform ${cartBounce ? "animate-[cartPulse_0.5s_ease-out]" : ""}`}>
                {cartCount > 99 ? "99+" : cartCount}
              </Badge>
            )}
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="h-9 w-9 md:h-10 md:w-10 md:order-2"
            aria-label="الرسائل"
            onClick={() => navigate("/messages")}
          >
            <MessageCircle className="h-5 w-5" />
          </Button>
          <div className="md:hidden">
            <ThemeToggle />
          </div>
          </div>
          <div className="col-start-3 row-start-1 flex w-full min-w-0 items-center justify-around md:contents">
          {user ? (
            <NotificationsDropdown />
          ) : (
            <Button variant="ghost" size="icon" aria-label="الإشعارات" className="h-9 w-9 md:hidden" onClick={() => navigate("/auth", { state: { from: "/notifications" } })}>
              <Bell className="h-5 w-5" />
            </Button>
          )}
          <Button 
            variant="ghost" 
            size="icon"
            className="hidden h-9 w-9 md:inline-flex md:h-10 md:w-10 md:order-2"
            onClick={() => navigate("/favorites")}
          >
            <Heart className="h-5 w-5" />
          </Button>
          <Button 
            variant="ghost" 
            size="icon"
            className="relative h-9 w-9 md:h-10 md:w-10 md:order-2"
            onClick={() => {
              if (compareCount > 0) {
                navigate(`/compare?products=${compareProducts.join(",")}`);
              } else {
                navigate("/compare");
              }
            }}
            title="مقارنة المنتجات"
          >
            <Scale className="h-5 w-5" />
            {compareCount > 0 && (
              <Badge className="absolute -top-1 -end-1 h-5 w-5 p-0 flex items-center justify-center text-xs bg-primary">
                {compareCount}
              </Badge>
            )}
          </Button>

          {user && (
            <>
              <div className="hidden md:block md:order-2"><PushNotificationManager variant="icon" /></div>
            </>
          )}

          {!loading && (
            user ? (
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon" aria-label="حسابي" className="h-9 w-9 md:h-10 md:w-10 md:order-2">
                    <User className="h-5 w-5" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56">
                  <DropdownMenuLabel>حسابي</DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={() => navigate("/dashboard")}>
                    <LayoutDashboard className="ml-2 h-4 w-4" />
                    <span>لوحة التحكم</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => navigate("/profile")}>
                    <User className="ml-2 h-4 w-4" />
                    <span>الملف الشخصي</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => navigate("/orders")}>
                    <ShoppingCart className="ml-2 h-4 w-4" />
                    <span>طلباتي</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => navigate("/account/addresses")}>
                    <Gift className="ml-2 h-4 w-4" />
                    <span>عناوين التوصيل</span>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={signOut} className="text-red-600">
                    <LogOut className="ml-2 h-4 w-4" />
                    <span>تسجيل الخروج</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : (
              <Button onClick={() => navigate("/auth", { state: { from: location.pathname + location.search } })} size="sm" aria-label="تسجيل الدخول" className="h-9 w-9 shrink-0 px-0 md:w-auto md:px-3 md:order-2">
                <User className="h-5 w-5 md:hidden" />
                <span className="hidden md:inline">تسجيل الدخول</span>
              </Button>
            )
          )}
          </div>
        </div>

        {/* Center - Search */}
        <div className="col-span-3 col-start-1 row-start-2 flex w-full min-w-0 items-center gap-1 md:order-none md:max-w-2xl md:flex-1">
          <SearchAutocomplete className="flex-1" />
          <Button 
            variant="outline" 
            size="icon"
            onClick={() => navigate("/search")}
            title="البحث المتقدم"
          >
            <SlidersHorizontal className="h-4 w-4" />
          </Button>
        </div>

        {/* Left side - Logo & Menu */}
        <div className="col-start-2 row-start-1 flex min-w-0 items-center justify-center gap-1 md:gap-4">
          <Sheet open={mobileMenuOpen} onOpenChange={setMobileMenuOpen}>
            <SheetTrigger asChild>
              <Button variant="ghost" size="icon" className="hidden h-10 w-10 md:inline-flex" aria-label="الفئات">
                <Menu className="h-5 w-5" />
              </Button>
            </SheetTrigger>
            <SheetContent side="right" className="w-[min(340px,calc(100vw-1rem))] max-w-[calc(100vw-1rem)] overflow-y-auto">
              <SheetHeader>
                <SheetTitle className="text-start text-lg">الفئات الأكثر شعبية</SheetTitle>
              </SheetHeader>
              <div className="mt-4">
                <CategoryDrawerList onNavigate={() => setMobileMenuOpen(false)} />
              </div>
              <div className="mt-6 flex flex-col gap-1 border-t pt-4 md:hidden">
                <div className="flex items-center gap-2">
                  <ThemeToggle />
                  {user && <PushNotificationManager variant="icon" />}
                </div>
                <Button variant="ghost" className="justify-start" onClick={() => { navigate("/turkish-products"); setMobileMenuOpen(false); }}>
                  منتجات تركية
                </Button>
                <Button 
                  variant="ghost" 
                  className="justify-start" 
                  onClick={() => {
                    navigate("/");
                    setMobileMenuOpen(false);
                  }}
                >
                  الرئيسية
                </Button>
                <Button 
                  variant="ghost" 
                  className="justify-start" 
                  onClick={() => {
                    navigate("/about");
                    setMobileMenuOpen(false);
                  }}
                >
                  من نحن
                </Button>
                <Button 
                  variant="ghost" 
                  className="justify-start" 
                  onClick={() => {
                    navigate("/faq");
                    setMobileMenuOpen(false);
                  }}
                >
                  الأسئلة الشائعة
                </Button>
                <div onClick={() => setMobileMenuOpen(false)}><ListingSectionNav /></div>
                <Button 
                  variant="ghost" 
                  className="justify-start" 
                  onClick={() => {
                    navigate("/contact");
                    setMobileMenuOpen(false);
                  }}
                >
                  اتصل بنا
                </Button>
                {user && (
                  <>
                    <Button 
                      variant="ghost" 
                      className="justify-start"
                      onClick={() => {
                        navigate("/orders");
                        setMobileMenuOpen(false);
                      }}
                    >
                      طلباتي
                    </Button>
                    <Button 
                      variant="ghost" 
                      className="justify-start"
                      onClick={() => {
                        navigate("/dashboard");
                        setMobileMenuOpen(false);
                      }}
                    >
                      لوحة التحكم
                    </Button>
                    <Button 
                      variant="ghost" 
                      className="justify-start"
                      onClick={() => {
                        navigate("/favorites");
                        setMobileMenuOpen(false);
                      }}
                    >
                      المفضلة
                    </Button>
                    <Button 
                      variant="ghost" 
                      className="justify-start text-red-600"
                      onClick={() => {
                        signOut();
                        setMobileMenuOpen(false);
                      }}
                    >
                      تسجيل الخروج
                    </Button>
                  </>
                )}
                {!user && (
                  <Button 
                    onClick={() => {
                      navigate("/auth", { state: { from: location.pathname + location.search } });
                      setMobileMenuOpen(false);
                    }}
                  >
                    تسجيل الدخول
                  </Button>
                )}
              </div>
            </SheetContent>
          </Sheet>
          <BrandLogo
            as="h1"
            onClick={() => navigate("/")}
            className="max-w-[160px] text-lg sm:max-w-[180px] sm:text-2xl md:max-w-none md:text-3xl"
          />
        </div>
      </div>

      {/* Mega Menu Navigation */}
      <nav className="hidden border-t bg-background/95 md:block">
        <div className="container flex h-10 min-w-0 items-center justify-between overflow-hidden px-3 sm:px-4">
          <div className="hidden shrink-0 md:block">
            <MegaMenu />
          </div>
          
          <div className="flex min-w-0 flex-1 items-center justify-start gap-4 overflow-x-auto scrollbar-hide [&>*]:shrink-0 md:justify-end">
            <NavLink 
              to="/" 
              className="text-sm font-medium text-muted-foreground hover:text-foreground transition-colors whitespace-nowrap"
              activeClassName="text-foreground font-semibold"
            >
              الرئيسية
            </NavLink>
            {sectionsOn.includes("new") && <NavLink to="/search?section=new" className="text-sm font-medium text-muted-foreground hover:text-foreground transition-colors whitespace-nowrap">جديد</NavLink>}
            {sectionsOn.includes("used") && <NavLink to="/search?section=used" className="text-sm font-medium text-muted-foreground hover:text-foreground transition-colors whitespace-nowrap">مستعمل</NavLink>}
            {sectionsOn.includes("wholesale") && <NavLink to="/search?section=wholesale" className="text-sm font-medium text-muted-foreground hover:text-foreground transition-colors whitespace-nowrap">جملة</NavLink>}
            <NavLink
              to="/turkish-products"
              className="text-sm font-medium text-muted-foreground hover:text-foreground transition-colors whitespace-nowrap"
              activeClassName="text-foreground font-semibold"
            >
              منتجات تركية
            </NavLink>
            <NavLink 
              to="/about" 
              className="text-sm font-medium text-muted-foreground hover:text-foreground transition-colors whitespace-nowrap hidden sm:block"
              activeClassName="text-foreground font-semibold"
            >
              من نحن
            </NavLink>
            <NavLink 
              to="/contact" 
              className="text-sm font-medium text-muted-foreground hover:text-foreground transition-colors whitespace-nowrap hidden sm:block"
              activeClassName="text-foreground font-semibold"
            >
              اتصل بنا
            </NavLink>
            {user && (
              <NavLink 
                to="/orders" 
                className="text-sm font-medium text-muted-foreground hover:text-foreground transition-colors whitespace-nowrap"
                activeClassName="text-foreground font-semibold"
              >
                طلباتي
              </NavLink>
            )}
          </div>
        </div>
      </nav>
    </header>
  );
};

export default Navbar;