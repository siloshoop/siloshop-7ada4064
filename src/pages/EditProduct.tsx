import ListingFieldsEditor from "@/components/product/ListingFieldsEditor";
import { emptyListingFields, listingColumns, listingFromProduct, listingSection, type ListingSection } from "@/lib/listingSections";
import { useFeatureFlags } from "@/hooks/useFeatureFlags";
import { sellerCategoryOptions, sellerSectionOptions } from "@/lib/storefrontFeatures";
import { flattenSubcategoryTree } from "@/lib/categoryTree";
import { useState, useEffect } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useAuth } from "@/hooks/useAuth";
import { supabase } from "@/integrations/supabase/client";
import Navbar from "@/components/Navbar";
import Footer from "@/components/Footer";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { CURRENCY_OPTIONS, currencySymbol } from "@/lib/currency";
import { SHIPPING_MODE_OPTIONS, resolveShippingMode, type ShippingMode } from "@/lib/shippingDisplay";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { useToast } from "@/hooks/use-toast";
import { Loader2, Save, Trash2, ChevronLeft, X } from "lucide-react";
import { productNumbersSchema, firstIssue, friendlyDbError } from "@/lib/productValidation";
import { useImageCropper } from "@/components/ImageCropDialog";
import { IMAGE_FORMAT_HINT, IMAGE_SIZE_GUIDES, UploadError, describeUploadError, validateImageFile } from "@/lib/uploadErrors";
import ProductVariantsManager from "@/components/seller/ProductVariantsManager";
import ProductColorsSizesEditor, { type ColorsSizesValue, emptyColorsSizes, rowsFor } from "@/components/seller/ProductColorsSizesEditor";
import { AGE_ATTR, inferOptionMode, parseSizeChart, productOptionColumns } from "@/lib/productOptions";
import ProductFeaturesEditor from "@/components/product/ProductFeaturesEditor";
import { normalizeFeatureRows, parseDimension, toFeatureRows, type FeatureRow } from "@/lib/productFeatures";
import { syncColorSizeVariants, COLOR_ATTR, SIZE_ATTR } from "@/lib/productVariantsSync";
import PlatformProductSettingsFields from "@/components/admin/PlatformProductSettingsFields";
import { emptyPlatformSettings, platformProductColumns, platformSettingsFromProduct, validatePlatformSettings, type PlatformSettings } from "@/lib/platformProductSettings";
import ColorLinksEditor from "@/components/seller/ColorLinksEditor";
import { loadColorLinkIds, saveColorLinks } from "@/lib/productColorLinks";

const SHIPPING_CLASSES = [
  { value: "عادي", label: "عادي" },
  { value: "قابل للكسر", label: "قابل للكسر" },
  { value: "ثقيل", label: "ثقيل" },
  { value: "سريع التلف", label: "سريع التلف" },
];

const slugify = (input: string) =>
  input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u0600-\u06FF]+/g, "-")
    .replace(/^-+|-+$/g, "");

interface EditProductProps {
  /** Owner-managed platform product: same form, plus platform shipping/payment settings. */
  platform?: boolean;
}

const EditProduct = ({ platform = false }: EditProductProps) => {
  const { id } = useParams();
  const { user, loading: authLoading } = useAuth();
  const [categories, setCategories] = useState<any[]>([]);
  const [subcategories, setSubcategories] = useState<any[]>([]);
  const [filteredSubcategories, setFilteredSubcategories] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [fetching, setFetching] = useState(true);
  const navigate = useNavigate();
  const { toast } = useToast();
  const { crop: cropImage, dialog: cropDialog } = useImageCropper("product");

  const [formData, setFormData] = useState({
    name: "",
    name_en: "",
    description: "",
    short_description: "",
    price: "",
    // No implicit default: the seller must pick the currency explicitly.
    currency: "" as string,
    original_price: "",
    stock_quantity: "",
    min_order_quantity: "1",
    max_order_quantity: "",
    shipping_cost: "0",
    shipping_mode: "" as ShippingMode | "",
    ships_within_days: "",
    video_url: "",
    category_id: "",
    subcategory_id: "",
    is_active: true,
    length_cm: "",
    width_cm: "",
    height_cm: "",
    shipping_weight: "",
    shipping_class: "",
    warranty: "",
    country_of_origin: "",
    slug: "",
    seo_title: "",
    seo_description: "",
    seo_keywords: "",
  });

  const [listing, setListing] = useState(emptyListingFields);
  const [featureRows, setFeatureRows] = useState<FeatureRow[]>([]);
  const [csz, setCsz] = useState<ColorsSizesValue>(emptyColorsSizes);
  const [platformSettings, setPlatformSettings] = useState<PlatformSettings>(emptyPlatformSettings);
  const [colorLinks, setColorLinks] = useState<string[]>([]);
  const backPath = platform ? "/admin/platform-products" : "/dashboard";

  const [existingImages, setExistingImages] = useState<string[]>([]);
  const [newFiles, setNewFiles] = useState<File[]>([]);
  const [newPreviews, setNewPreviews] = useState<string[]>([]);

  // Owner switches: sellers may keep the product's saved section/category but can only move it into enabled ones.
  const { flags } = useFeatureFlags();
  const [savedPlacement, setSavedPlacement] = useState<{ section: ListingSection; category: string } | null>(null);
  const sectionOptions = platform ? undefined : sellerSectionOptions(flags, savedPlacement?.section);
  const categoryOptions = platform ? categories : sellerCategoryOptions(categories, savedPlacement?.category);

  useEffect(() => {
    if (!authLoading && !user) {
      navigate("/auth", { replace: true });
    }
  }, [user, authLoading, navigate]);

  useEffect(() => {
    const fetchData = async () => {
      try {
        // Fetch categories and subcategories
        const [{ data: categoriesData }, { data: subcategoriesData }] = await Promise.all([
          supabase.from("categories").select("*").order("name_ar"),
          supabase.from("subcategories").select("*").eq("is_active", true).order("sort_order")
        ]);
        setCategories(categoriesData || []);
        setSubcategories(subcategoriesData || []);

        // Fetch product
        if (id && user) {
          const base = supabase.from("products").select("*").eq("id", id);
          // Sellers open only their own products; the owner opens platform products.
          const { data: product, error } = await (platform
            ? base.eq("product_type", "platform")
            : base.eq("vendor_id", user.id)
          ).single();

          if (error) throw error;

          if (product) {
            const p = product as any;
            setFormData({
              name: product.name,
              name_en: p.name_en || "",
              description: product.description || "",
              short_description: p.short_description || "",
              price: product.price.toString(),
              currency: (p.currency as string) || "",
              original_price: product.original_price?.toString() || "",
              stock_quantity: product.stock_quantity?.toString() || "0",
              min_order_quantity: p.min_order_quantity?.toString() || "1",
              max_order_quantity: p.max_order_quantity?.toString() || "",
              shipping_cost: p.shipping_cost?.toString() || "0",
              shipping_mode: resolveShippingMode(p.shipping_mode, p.shipping_cost) ?? "",
              ships_within_days: p.ships_within_days?.toString() || "",
              video_url: p.video_url || "",
              category_id: product.category_id || "",
              subcategory_id: product.subcategory_id || "",
              is_active: product.is_active ?? true,
              length_cm: p.length_cm?.toString() || "",
              width_cm: p.width_cm?.toString() || "",
              height_cm: p.height_cm?.toString() || "",
              shipping_weight: p.shipping_weight?.toString() || "",
              shipping_class: p.shipping_class || "",
              warranty: p.warranty || "",
              country_of_origin: p.country_of_origin || "",
              slug: p.slug || "",
              seo_title: p.seo_title || "",
              seo_description: p.seo_description || "",
              seo_keywords: p.seo_keywords || "",
            });

            setListing(listingFromProduct(p));
            setSavedPlacement({ section: listingSection(p.listing_section), category: p.category_id ?? "" });
            setFeatureRows(toFeatureRows(p.features));
            if (platform) setPlatformSettings(platformSettingsFromProduct(p));
            loadColorLinkIds(id).then(setColorLinks, () => setColorLinks([]));

            const colors: string[] = Array.isArray(p.colors) ? p.colors : [];
            const sizes: string[] = Array.isArray(p.sizes) ? p.sizes : [];
            const { data: vRows } = await supabase
              .from("product_variants")
              .select("attributes, stock_quantity, price, image_url")
              .eq("product_id", id)
              .order("sort_order");
            const existingRows = (vRows ?? [])
              .map((v: any) => ({
                color: (v.attributes || {})[COLOR_ATTR] || "",
                size: (v.attributes || {})[SIZE_ATTR] || "",
                age: (v.attributes || {})[AGE_ATTR] || "",
                stock_quantity: String(v.stock_quantity ?? 0),
                price: v.price != null ? String(v.price) : "",
              }))
              .filter((r) => r.color || r.size || r.age);
            const colorImages: Record<string, string> = {};
            for (const v of (vRows ?? []) as any[]) {
              const c = (v.attributes || {})[COLOR_ATTR];
              if (c && v.image_url && !colorImages[c]) colorImages[c] = v.image_url;
            }
            const ages: string[] = Array.isArray(p.age_ranges) ? p.age_ranges : [];
            const mode = inferOptionMode(sizes, ages);
            const loaded = {
              colors,
              mode,
              sizes,
              ages,
              sizeChart: sizes.length > 0 ? parseSizeChart(p.size_chart) : null,
              colorImages,
            };
            setCsz({ ...loaded, variants: rowsFor(loaded, existingRows) });

            // Set existing images
            const images = product.images || [];
            if (product.image_url && !images.includes(product.image_url)) {
              images.unshift(product.image_url);
            }
            setExistingImages(images);
          }
        }
      } catch (error) {
        toast({
          title: "خطأ",
          description: error.message,
          variant: "destructive",
        });
        navigate(backPath);
      } finally {
        setFetching(false);
      }
    };

    fetchData();
  }, [id, user, navigate, toast, platform]);

  // Filter subcategories when category changes
  useEffect(() => {
    if (formData.category_id) {
      const filtered = subcategories.filter(s => s.category_id === formData.category_id);
      setFilteredSubcategories(filtered);
    } else {
      setFilteredSubcategories([]);
    }
  }, [formData.category_id, subcategories]);

  const handleCategoryChange = (value: string) => {
    setFormData(prev => ({ 
      ...prev, 
      category_id: value,
      subcategory_id: "" // Reset subcategory when category changes
    }));
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    if (files.length === 0) return;

    const totalImages = existingImages.length + newFiles.length + files.length;
    if (totalImages > 5) {
      toast({
        title: "خطأ",
        description: "يمكنك رفع 5 صور كحد أقصى",
        variant: "destructive",
      });
      return;
    }

    const validatedFiles: File[] = [];
    const previews: string[] = [];

    for (const file of files) {
      const invalid = validateImageFile(file, "product");
      if (invalid) {
        toast({ title: "تعذّر إضافة الصورة", description: invalid, variant: "destructive" });
        continue;
      }
      const croppedFile = await cropImage(file);
      if (!croppedFile) continue;

      validatedFiles.push(croppedFile);
      previews.push(URL.createObjectURL(croppedFile));
    }

    if (validatedFiles.length > 0) {
      setNewFiles([...newFiles, ...validatedFiles]);
      setNewPreviews([...newPreviews, ...previews]);
      
      toast({
        title: "تم بنجاح",
        description: `تم إضافة ${validatedFiles.length} صورة`,
      });
    }
  };

  const removeExistingImage = (index: number) => {
    setExistingImages(existingImages.filter((_, i) => i !== index));
  };

  const removeNewImage = (index: number) => {
    setNewFiles(newFiles.filter((_, i) => i !== index));
    setNewPreviews(newPreviews.filter((_, i) => i !== index));
  };

  const uploadNewImages = async (): Promise<string[]> => {
    if (newFiles.length === 0 || !user) return [];

    const uploadedUrls: string[] = [];

    for (const file of newFiles) {
      const fileExt = file.name.split('.').pop();
      const fileName = `${user.id}/${Date.now()}-${Math.random().toString(36).substring(7)}.${fileExt}`;

      const { error } = await supabase.storage
        .from('product-images')
        .upload(fileName, file);

      if (error) throw new UploadError(describeUploadError(error, file));

      const { data: { publicUrl } } = supabase.storage
        .from('product-images')
        .getPublicUrl(fileName);

      uploadedUrls.push(publicUrl);
    }

    return uploadedUrls;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !id) return;
    if (platform) {
      const platformError = validatePlatformSettings(platformSettings);
      if (platformError) {
        toast({ title: "إعدادات منتج المنصة", description: platformError, variant: "destructive" });
        return;
      }
    }

    setLoading(true);
    try {
      const parsed = productNumbersSchema.safeParse({
        name: formData.name,
        price: formData.price,
        original_price: formData.original_price,
        shipping_cost: formData.shipping_cost,
        stock_quantity: formData.stock_quantity,
        ships_within_days: formData.ships_within_days,
      });

      if (!CURRENCY_OPTIONS.some((c) => c.value === formData.currency)) {
        toast({ title: "العملة مطلوبة", description: "يرجى اختيار عملة السعر (ل.س أو $)", variant: "destructive" });
        setLoading(false);
        return;
      }

      if (!parsed.success) {
        toast({ title: "بيانات غير صالحة", description: firstIssue(parsed.error), variant: "destructive" });
        setLoading(false);
        return;
      }
      const values = parsed.data;

      const lengthCm = parseDimension(formData.length_cm, "الطول");
      const widthCm = parseDimension(formData.width_cm, "العرض");
      const dimError = !lengthCm.ok ? lengthCm.error : !widthCm.ok ? widthCm.error : null;
      if (dimError) {
        toast({ title: "بيانات غير صالحة", description: dimError, variant: "destructive" });
        setLoading(false);
        return;
      }
      const features = normalizeFeatureRows(featureRows);
      if (!features.ok) {
        toast({ title: "ميزات المنتج", description: features.error, variant: "destructive" });
        setLoading(false);
        return;
      }

      if (formData.short_description && formData.short_description.length > 300) {
        toast({ title: "بيانات غير صالحة", description: "الوصف المختصر يجب ألا يتجاوز 300 حرف", variant: "destructive" });
        setLoading(false);
        return;
      }

      const minQty = formData.min_order_quantity ? parseInt(formData.min_order_quantity, 10) : 1;
      const listingData = listingColumns(listing, values.price, minQty);
      const maxQty = formData.max_order_quantity ? parseInt(formData.max_order_quantity, 10) : null;
      if (maxQty !== null && minQty !== null && maxQty < minQty) {
        toast({
          title: "بيانات غير صالحة",
          description: "الحد الأقصى للطلب يجب أن يكون أكبر من أو يساوي الحد الأدنى",
          variant: "destructive",
        });
        setLoading(false);
        return;
      }

      const finalSlug = formData.slug.trim()
        ? slugify(formData.slug)
        : slugify(formData.name_en || formData.name);

      // Upload new images
      const newImageUrls = await uploadNewImages();
      
      // Combine existing and new images
      const allImages = [...existingImages, ...newImageUrls];

      if (allImages.length === 0) {
        toast({
          title: "خطأ",
          description: "يرجى اختيار صورة واحدة على الأقل للمنتج",
          variant: "destructive",
        });
        setLoading(false);
        return;
      }

      const { error } = await supabase
        .from("products")
        .update({
          ...listingData,
          name: values.name,
          name_en: formData.name_en.trim() || null,
          description: formData.description,
          short_description: formData.short_description.trim() || null,
          price: values.price,
          currency: formData.currency,
          original_price: values.original_price ?? null,
          stock_quantity: values.stock_quantity,
          min_order_quantity: minQty,
          max_order_quantity: maxQty,
          shipping_mode: formData.shipping_mode || null,
          shipping_cost: formData.shipping_mode === "fixed" || !formData.shipping_mode ? (values.shipping_cost ?? 0) : 0,
          ships_within_days: values.ships_within_days ?? null,
          video_url: formData.video_url.trim() || null,
          category_id: formData.category_id || null,
          subcategory_id: formData.subcategory_id || null,
          image_url: allImages[0],
          images: allImages,
          is_active: formData.is_active,
          shipping_weight: formData.shipping_weight ? Number(formData.shipping_weight) : null,
          length_cm: lengthCm.value,
          width_cm: widthCm.value,
          features: features.features,
          shipping_class: formData.shipping_class || null,
          warranty: formData.warranty.trim() || null,
            country_of_origin: formData.country_of_origin.trim() || null,
          ...productOptionColumns(csz),
          slug: finalSlug || null,
          seo_title: formData.seo_title.trim() || null,
          seo_description: formData.seo_description.trim() || null,
          seo_keywords: formData.seo_keywords.trim() || null,
          updated_at: new Date().toISOString(),
          ...(platform ? platformProductColumns(platformSettings) : {}),
        } as any)
        .eq("id", id)
        .eq(platform ? "product_type" : "vendor_id", platform ? "platform" : user.id);

      if (error) throw error;

      if (id) {
        try {
          await syncColorSizeVariants(id, csz.variants, csz.mode, csz.colorImages);
        } catch {
          toast({
            title: "تم تحديث المنتج",
            description: "تعذّر حفظ بعض تركيبات الألوان/المقاسات، يرجى المحاولة مرة أخرى.",
            variant: "destructive",
          });
        }
      }



      const linkError = await saveColorLinks(id, colorLinks);
      if (linkError) toast({ title: "تم تحديث المنتج", description: linkError, variant: "destructive" });

      let reviewAgain = false;
      if (id && !platform) {
        const { data: after } = await supabase
          .from("products")
          .select("moderation_status")
          .eq("id", id)
          .maybeSingle();
        reviewAgain = after?.moderation_status === "pending";
      }

      toast({
        title: "تم بنجاح",
        description: reviewAgain
          ? "تم حفظ التعديلات وأُعيد المنتج إلى قيد المراجعة، وسيظهر للمشترين بعد موافقة الإدارة."
          : "تم تحديث المنتج بنجاح",
      });

      navigate(backPath);
    } catch (error) {
      toast({
        title: "خطأ",
        description: error instanceof UploadError ? error.message : friendlyDbError(error),
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  };

  const handleDelete = async () => {
    if (!user || !id) return;
    
    if (!confirm("هل أنت متأكد من حذف هذا المنتج؟")) return;

    setLoading(true);
    const { data, error } = await supabase.rpc("delete_or_archive_product", {
      _product_id: id,
    });
    setLoading(false);

    if (error) {
      toast({
        title: "تعذّر تنفيذ العملية",
        description: "حدث خطأ غير متوقع. يرجى المحاولة مرة أخرى.",
        variant: "destructive",
      });
      return;
    }

    toast({
      title: data === "deleted" ? "تم الحذف" : "تمت الأرشفة",
      description:
        data === "deleted"
          ? "تم حذف المنتج نهائياً."
          : "لا يمكن حذف هذا المنتج نهائياً لأنه مرتبط بطلبات عملاء موجودة. تمت أرشفته بدلاً من ذلك.",
    });

    navigate(backPath);
  };

  if (authLoading || fetching) {
    return (
      <div className="min-h-screen flex flex-col">
        <Navbar />
        <div className="flex-1 flex items-center justify-center">
          <Loader2 className="h-8 w-8 animate-spin text-primary" />
        </div>
        <Footer />
      </div>
    );
  }

  return (
    <div className="flex min-h-screen min-w-0 flex-col overflow-x-clip">
      <Navbar />
      <main className="container min-w-0 flex-1 px-3 py-6 sm:px-4 sm:py-8">
        <Card className="mx-auto min-w-0 max-w-3xl">
          <CardHeader className="p-4 sm:p-6">
            <CardTitle className="text-2xl leading-tight sm:text-3xl">{platform ? "تعديل منتج المنصة" : "تعديل المنتج"}</CardTitle>
            <CardDescription>تحديث معلومات وصور المنتج</CardDescription>
          </CardHeader>
          <CardContent className="min-w-0 p-4 pt-0 sm:p-6 sm:pt-0">
            <form onSubmit={handleSubmit} className="space-y-6">
              <Accordion type="multiple" defaultValue={["basic"]} className="w-full">
                <AccordionItem value="basic">
                  <AccordionTrigger>معلومات أساسية</AccordionTrigger>
                  <AccordionContent className="space-y-4">
                    <ListingFieldsEditor value={listing} onChange={setListing} currency={formData.currency} sections={sectionOptions} showSection={platform} />
                    <div className="space-y-2">
                      <Label htmlFor="name">اسم المنتج *</Label>
                      <Input
                        id="name"
                        value={formData.name}
                        onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                        required
                        placeholder="أدخل اسم المنتج"
                      />
                    </div>

                    <div className="space-y-2">
                      <Label htmlFor="name_en">اسم المنتج بالإنجليزية (اختياري)</Label>
                      <Input
                        id="name_en"
                        value={formData.name_en}
                        onChange={(e) => setFormData({ ...formData, name_en: e.target.value })}
                        placeholder="Product name in English"
                      />
                    </div>

                    <div className="space-y-2">
                      <Label htmlFor="short_description">وصف مختصر (حتى 300 حرف)</Label>
                      <Textarea
                        id="short_description"
                        value={formData.short_description}
                        onChange={(e) => setFormData({ ...formData, short_description: e.target.value.slice(0, 300) })}
                        rows={2}
                      />
                      <p className="text-xs text-muted-foreground text-left">
                        {formData.short_description.length}/300
                      </p>
                    </div>

                    <div className="space-y-2">
                      <Label htmlFor="description">الوصف</Label>
                      <Textarea
                        id="description"
                        value={formData.description}
                        onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                        placeholder="وصف تفصيلي للمنتج"
                        rows={4}
                      />
                    </div>

                    <div className="space-y-2">
                      <Label htmlFor="video_url">رابط فيديو المنتج (اختياري)</Label>
                      <Input
                        id="video_url"
                        type="url"
                        inputMode="url"
                        value={formData.video_url}
                        onChange={(e) => setFormData({ ...formData, video_url: e.target.value })}
                        placeholder="https://youtube.com/watch?v=... أو رابط mp4"
                      />
                      <p className="text-xs text-muted-foreground">
                        يظهر الفيديو داخل معرض صور المنتج (يوتيوب، فيميو، أو ملف mp4).
                      </p>
                    </div>

                    <div className="grid grid-cols-2 gap-4">
                      <div className="space-y-2">
                        <Label htmlFor="length_cm">الطول (سم)</Label>
                        <Input
                          id="length_cm"
                          type="number"
                          inputMode="decimal"
                          step="0.1"
                          min={0}
                          dir="ltr"
                          value={formData.length_cm}
                          onChange={(e) => setFormData({ ...formData, length_cm: e.target.value })}
                          placeholder="مثال: 220"
                        />
                      </div>
                      <div className="space-y-2">
                        <Label htmlFor="width_cm">العرض (سم)</Label>
                        <Input
                          id="width_cm"
                          type="number"
                          inputMode="decimal"
                          step="0.1"
                          min={0}
                          dir="ltr"
                          value={formData.width_cm}
                          onChange={(e) => setFormData({ ...formData, width_cm: e.target.value })}
                          placeholder="مثال: 160"
                        />
                      </div>
                    </div>

                    {/* Category Selection - Amazon Style */}
                    <div className="space-y-4 p-4 bg-muted/30 rounded-lg border">
                      <h3 className="font-semibold text-lg flex items-center gap-2">
                        <ChevronLeft className="h-5 w-5" />
                        تصنيف المنتج
                      </h3>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div className="space-y-2">
                          <Label htmlFor="category">الفئة الرئيسية</Label>
                          <Select
                            value={formData.category_id}
                            onValueChange={handleCategoryChange}
                          >
                            <SelectTrigger>
                              <SelectValue placeholder="اختر الفئة الرئيسية" />
                            </SelectTrigger>
                            <SelectContent>
                              {categoryOptions.map((category) => (
                                <SelectItem key={category.id} value={category.id}>
                                  {category.name_ar}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>

                        <div className="space-y-2">
                          <Label htmlFor="subcategory">التصنيف الفرعي (اختياري)</Label>
                          <Select
                            value={formData.subcategory_id || "__none__"}
                            onValueChange={(value) =>
                              setFormData({ ...formData, subcategory_id: value === "__none__" ? "" : value })
                            }
                            disabled={!formData.category_id}
                          >
                            <SelectTrigger>
                              <SelectValue placeholder={
                                !formData.category_id
                                  ? "اختر الفئة أولاً"
                                  : "بدون تصنيف فرعي"
                              } />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="__none__">بدون تصنيف فرعي</SelectItem>
                              {flattenSubcategoryTree(filteredSubcategories).map((sub) => (
                                <SelectItem key={sub.id} value={sub.id} className={sub.depth ? "ps-10 text-sm" : "font-semibold"}>
                                  {sub.label}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                      </div>

                      {formData.category_id && formData.subcategory_id && (
                        <div className="flex items-center gap-2 text-sm text-muted-foreground bg-background p-2 rounded">
                          <span>المسار:</span>
                          <span className="font-medium text-foreground">
                            {categories.find(c => c.id === formData.category_id)?.name_ar}
                          </span>
                          <ChevronLeft className="h-4 w-4" />
                          <span className="font-medium text-primary">
                            {filteredSubcategories.find(s => s.id === formData.subcategory_id)?.name_ar}
                          </span>
                        </div>
                      )}
                    </div>

                    <div className="space-y-2">
                      <Label>الصور الحالية</Label>
                      {existingImages.length > 0 ? (
                        <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
                          {existingImages.map((img, index) => (
                            <div key={index} className="relative">
                              <img loading="lazy" decoding="async"
                                src={img}
                                alt={`صورة ${index + 1}`}
                                className="w-full h-32 object-cover rounded-lg"
                              />
                              <Button
                                type="button"
                                variant="destructive"
                                size="sm"
                                className="absolute top-2 left-2"
                                onClick={() => removeExistingImage(index)}
                              >
                                حذف
                              </Button>
                              {index === 0 && (
                                <div className="absolute bottom-2 right-2 bg-primary text-primary-foreground text-xs px-2 py-1 rounded">
                                  صورة رئيسية
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      ) : (
                        <p className="text-sm text-muted-foreground">لا توجد صور حالية</p>
                      )}
                    </div>

                    <div className="space-y-2">
                      <Label htmlFor="new-images">إضافة صور جديدة</Label>
                      <Input
                        id="new-images"
                        type="file"
                        accept="image/jpeg,image/jpg,image/png,image/webp,image/gif"
                        onChange={handleFileChange}
                        className="cursor-pointer"
                        multiple
                        disabled={existingImages.length + newFiles.length >= 5}
                      />
                      <p className="text-sm text-muted-foreground">
                        يمكنك رفع حتى {5 - existingImages.length - newFiles.length} صور إضافية · {IMAGE_SIZE_GUIDES.product} · {IMAGE_FORMAT_HINT.replace("5 ميجابايت", "50 ميجابايت")}
                      </p>
                      {cropDialog}

                      {newPreviews.length > 0 && (
                        <div className="grid grid-cols-2 md:grid-cols-3 gap-4 mt-4">
                          {newPreviews.map((preview, index) => (
                            <div key={index} className="relative">
                              <img loading="lazy" decoding="async"
                                src={preview}
                                alt={`صورة جديدة ${index + 1}`}
                                className="w-full h-32 object-cover rounded-lg"
                              />
                              <Button
                                type="button"
                                variant="destructive"
                                size="sm"
                                className="absolute top-2 left-2"
                                onClick={() => removeNewImage(index)}
                              >
                                حذف
                              </Button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </AccordionContent>
                </AccordionItem>

                <AccordionItem value="pricing">
                  <AccordionTrigger>السعر والمخزون</AccordionTrigger>
                  <AccordionContent className="space-y-4">
                     <div className="grid grid-cols-1 gap-4 min-[360px]:grid-cols-2">
                      <div className="space-y-2">
                        <Label htmlFor="price">{listing.listing_section === "wholesale" ? "سعر القطعة الفردي *" : "السعر *"}</Label>
                        <Input
                          id="price"
                          type="number"
                          step="0.01"
                          value={formData.price}
                          onChange={(e) => setFormData({ ...formData, price: e.target.value })}
                          required
                          placeholder="0.00"
                        />
                      </div>

                      <div className="space-y-2">
                        <Label htmlFor="currency">العملة *</Label>
                        <Select
                          value={formData.currency}
                          onValueChange={(v) => setFormData({ ...formData, currency: v })}
                        >
                          <SelectTrigger id="currency">
                            <SelectValue placeholder="اختر العملة" />
                          </SelectTrigger>
                          <SelectContent>
                            {CURRENCY_OPTIONS.map((c) => (
                              <SelectItem key={c.value} value={c.value}>
                                {c.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>

                    </div>

                    <div className="space-y-2">
                      <Label htmlFor="stock_quantity">الكمية المتوفرة *</Label>
                      <Input
                        id="stock_quantity"
                        type="number"
                        value={formData.stock_quantity}
                        onChange={(e) => setFormData({ ...formData, stock_quantity: e.target.value })}
                        required
                        placeholder="0"
                      />
                    </div>

                    <div className="grid grid-cols-1 gap-4 min-[360px]:grid-cols-2">
                      <div className="space-y-2">
                        <Label htmlFor="min_order_quantity">الحد الأدنى للطلب</Label>
                        <Input
                          id="min_order_quantity"
                          type="number"
                          min="1"
                          value={formData.min_order_quantity}
                          onChange={(e) => setFormData({ ...formData, min_order_quantity: e.target.value })}
                        />
                      </div>
                      <div className="space-y-2">
                        <Label htmlFor="max_order_quantity">الحد الأقصى للطلب (اختياري)</Label>
                        <Input
                          id="max_order_quantity"
                          type="number"
                          min="1"
                          value={formData.max_order_quantity}
                          onChange={(e) => setFormData({ ...formData, max_order_quantity: e.target.value })}
                          placeholder="بدون حد"
                        />
                      </div>
                    </div>
                  </AccordionContent>
                </AccordionItem>

                <AccordionItem value="shipping">
                  <AccordionTrigger>الشحن</AccordionTrigger>
                  <AccordionContent className="space-y-4">
                    {platform ? (
                      <PlatformProductSettingsFields value={platformSettings} onChange={setPlatformSettings} currency={formData.currency} />
                    ) : (
                    <>
                    <div className="space-y-2">
                      <Label>طريقة الشحن</Label>
                      <RadioGroup
                        value={formData.shipping_mode}
                        onValueChange={(value) =>
                          setFormData({ ...formData, shipping_mode: value as ShippingMode })
                        }
                        className="grid gap-2 sm:grid-cols-3"
                      >
                        {SHIPPING_MODE_OPTIONS.map((option) => (
                          <Label
                            key={option.value}
                            className={`flex cursor-pointer flex-col items-start gap-1 rounded-lg border p-3 text-sm font-normal transition-colors ${
                              formData.shipping_mode === option.value
                                ? "border-primary bg-primary/5"
                                : "border-border"
                            }`}
                          >
                            <span className="flex items-center gap-2">
                              <RadioGroupItem value={option.value} />
                              <span className="font-medium">{option.label}</span>
                            </span>
                            <span className="text-xs text-muted-foreground">{option.hint}</span>
                          </Label>
                        ))}
                      </RadioGroup>
                    </div>

                    {formData.shipping_mode === "fixed" && (
                      <div className="space-y-2">
                        <Label htmlFor="shipping_cost">
                          سعر الشحن الثابت ({currencySymbol(formData.currency)}) — بنفس عملة سعر المنتج
                        </Label>
                        <Input
                          id="shipping_cost"
                          type="number"
                          step="0.01"
                          min="0"
                          value={formData.shipping_cost}
                          onChange={(e) => setFormData({ ...formData, shipping_cost: e.target.value })}
                          placeholder="مثال: 5000"
                        />
                      </div>
                    )}

                    </>
                    )}

                    <div className="space-y-2">
                      <Label htmlFor="ships_within_days">مدة التجهيز والشحن (أيام)</Label>
                      <Input
                        id="ships_within_days"
                        type="number"
                        min="0"
                        max="60"
                        value={formData.ships_within_days}
                        onChange={(e) => setFormData({ ...formData, ships_within_days: e.target.value })}
                        placeholder="مثال: 3"
                      />
                      <p className="text-xs text-muted-foreground">تُعرض للمشتري كـ «يشحن خلال X أيام».</p>
                    </div>


                    <div className="grid grid-cols-1 gap-4 min-[360px]:grid-cols-2">
                      <div className="space-y-2">
                        <Label htmlFor="shipping_weight">وزن الشحن (كغ) (اختياري)</Label>
                        <Input
                          id="shipping_weight"
                          type="number"
                          step="0.001"
                          value={formData.shipping_weight}
                          onChange={(e) => setFormData({ ...formData, shipping_weight: e.target.value })}
                        />
                      </div>
                      <div className="space-y-2">
                        <Label htmlFor="shipping_class">فئة الشحن</Label>
                        <Select
                          value={formData.shipping_class}
                          onValueChange={(value) => setFormData({ ...formData, shipping_class: value })}
                        >
                          <SelectTrigger>
                            <SelectValue placeholder="اختر فئة الشحن" />
                          </SelectTrigger>
                          <SelectContent>
                            {SHIPPING_CLASSES.map((c) => (
                              <SelectItem key={c.value} value={c.value}>
                                {c.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    </div>

                    <div className="space-y-2">
                      <Label htmlFor="warranty">الضمان (اختياري)</Label>
                      <Input
                        id="warranty"
                        value={formData.warranty}
                        onChange={(e) => setFormData({ ...formData, warranty: e.target.value })}
                      />
                    </div>


                  </AccordionContent>
                </AccordionItem>

                <AccordionItem value="specs">
                  <AccordionTrigger>الألوان والمقاس أو العمر (اختياري)</AccordionTrigger>
                  <AccordionContent className="space-y-4">
                    <ProductColorsSizesEditor value={csz} onChange={setCsz} />
                    <ColorLinksEditor productId={id} platform={platform} value={colorLinks} onChange={setColorLinks} />
                  </AccordionContent>
                </AccordionItem>


                <AccordionItem value="features">
                  <AccordionTrigger>ميزات المنتج (اختياري)</AccordionTrigger>
                  <AccordionContent className="space-y-4">
                    <ProductFeaturesEditor value={featureRows} onChange={setFeatureRows} />
                  </AccordionContent>
                </AccordionItem>

                <AccordionItem value="seo">
                  <AccordionTrigger>SEO (اختياري)</AccordionTrigger>
                  <AccordionContent className="space-y-4">
                    <div className="space-y-2">
                      <Label htmlFor="slug">الرابط المختصر (اختياري)</Label>
                      <Input
                        id="slug"
                        value={formData.slug}
                        onChange={(e) => setFormData({ ...formData, slug: e.target.value })}
                        placeholder="سيتم اشتقاقه تلقائياً من اسم المنتج إن تُرك فارغاً"
                      />
                    </div>

                    <div className="space-y-2">
                      <Label htmlFor="seo_title">عنوان SEO (اختياري)</Label>
                      <Input
                        id="seo_title"
                        value={formData.seo_title}
                        onChange={(e) => setFormData({ ...formData, seo_title: e.target.value.slice(0, 60) })}
                      />
                      <p className="text-xs text-muted-foreground text-left">{formData.seo_title.length}/60</p>
                    </div>

                    <div className="space-y-2">
                      <Label htmlFor="seo_description">وصف SEO (اختياري)</Label>
                      <Textarea
                        id="seo_description"
                        value={formData.seo_description}
                        onChange={(e) => setFormData({ ...formData, seo_description: e.target.value.slice(0, 160) })}
                        rows={3}
                      />
                      <p className="text-xs text-muted-foreground text-left">{formData.seo_description.length}/160</p>
                    </div>

                    <div className="space-y-2">
                      <Label htmlFor="seo_keywords">كلمات مفتاحية (اختياري، مفصولة بفاصلة)</Label>
                      <Input
                        id="seo_keywords"
                        value={formData.seo_keywords}
                        onChange={(e) => setFormData({ ...formData, seo_keywords: e.target.value })}
                      />
                    </div>
                  </AccordionContent>
                </AccordionItem>

                <AccordionItem value="variants">
                  <AccordionTrigger>الخيارات والمتغيرات</AccordionTrigger>
                  <AccordionContent>
                    {id && <ProductVariantsManager productId={id} />}
                  </AccordionContent>
                </AccordionItem>
              </Accordion>

              <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-3 sm:flex sm:gap-4">
                <Button type="submit" className="min-w-0 whitespace-normal sm:flex-1" size="lg" disabled={loading}>
                  {loading ? (
                    <>
                      <Loader2 className="ml-2 h-5 w-5 animate-spin" />
                      جاري الحفظ...
                    </>
                  ) : (
                    <>
                      <Save className="ml-2 h-5 w-5" />
                      حفظ التغييرات
                    </>
                  )}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => navigate(backPath)}
                  className="min-w-0 whitespace-normal"
                  disabled={loading}
                >
                  إلغاء
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  onClick={handleDelete}
                  disabled={loading}
                >
                  <Trash2 className="h-5 w-5" />
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      </main>
      <Footer />
    </div>
  );
};

export default EditProduct;
