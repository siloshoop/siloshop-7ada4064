import { useSearchParams } from "react-router-dom";
import AdminLayout from "@/components/admin/AdminLayout";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import SupplierOverview from "@/components/admin/supplier/SupplierOverview";
import SupplierProductsTab from "@/components/admin/supplier/SupplierProductsTab";
import SupplierSuppliersTab from "@/components/admin/supplier/SupplierSuppliersTab";
import SupplierRatesTab from "@/components/admin/supplier/SupplierRatesTab";

const TABS = ["overview", "products", "suppliers", "rates"];

/** Owner-only. Works on SiloShop-owned products only; every rule is enforced by the database. */
const SupplierMonitor = () => {
  const [params, setParams] = useSearchParams();
  const tab = TABS.includes(params.get("tab") ?? "") ? params.get("tab")! : "overview";
  return (
    <AdminLayout
      title="مراقب الموردين الذكي"
      description="SiloShop Smart Supplier Monitor — أسعار وتوفر الموردين لمنتجات SiloShop فقط. لا يمس منتجات البائعين ولا حالة النشر."
    >
      <Tabs dir="rtl" value={tab} onValueChange={(v) => setParams((prev) => {
        const next = new URLSearchParams(prev);
        if (v === "overview") next.delete("tab"); else next.set("tab", v);
        for (const k of ["q", "f", "page", "product"]) next.delete(k);
        return next;
      }, { replace: true })}>
        <TabsList className="mb-4 grid w-full grid-cols-4">
          <TabsTrigger value="overview">نظرة عامة</TabsTrigger>
          <TabsTrigger value="products">المنتجات</TabsTrigger>
          <TabsTrigger value="suppliers">الموردون</TabsTrigger>
          <TabsTrigger value="rates">أسعار الصرف</TabsTrigger>
        </TabsList>
        <TabsContent value="overview"><SupplierOverview /></TabsContent>
        <TabsContent value="products"><SupplierProductsTab /></TabsContent>
        <TabsContent value="suppliers"><SupplierSuppliersTab /></TabsContent>
        <TabsContent value="rates"><SupplierRatesTab /></TabsContent>
      </Tabs>
    </AdminLayout>
  );
};

export default SupplierMonitor;
