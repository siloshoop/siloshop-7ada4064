import type { ListingSection } from "@/lib/listingSections";

/**
 * Owner-controlled storefront switches. The same rules are enforced in the
 * database (trg_enforce_storefront_feature_gates); these helpers only decide
 * what the storefront and the seller forms show.
 */
type Flags = Record<string, boolean>;

export const SECTION_FLAG: Record<ListingSection, string> = {
  new: "listing_new",
  used: "listing_used",
  wholesale: "listing_wholesale",
};
export const SHOP_BY_CATEGORY_FLAG = "shop_by_category";
export const STOREFRONT_FLAG_KEYS: readonly string[] = [...Object.values(SECTION_FLAG), SHOP_BY_CATEGORY_FLAG];

const ALL_SECTIONS: ListingSection[] = ["new", "used", "wholesale"];

/** Sections whose storefront entry points are shown. */
export const enabledSections = (flags: Flags): ListingSection[] =>
  ALL_SECTIONS.filter((s) => flags[SECTION_FLAG[s]] === true);

/**
 * Used and Wholesale are hidden completely while their switch is off: listings, search,
 * direct links and seller filters. New Products only loses its entry points, so the
 * catalogue never goes empty.
 */
export const sectionVisible = (flags: Flags, section: ListingSection): boolean =>
  section === "new" || flags[SECTION_FLAG[section]] === true;

/** The section a listing page may show for a requested one: a hidden section falls back to New. */
export const visibleSection = (flags: Flags, requested: ListingSection): ListingSection =>
  sectionVisible(flags, requested) ? requested : "new";

/** Sections a seller may pick; the product's saved section stays selectable so existing products remain editable. */
export const sellerSectionOptions = (flags: Flags, saved?: ListingSection | null): ListingSection[] =>
  ALL_SECTIONS.filter((s) => flags[SECTION_FLAG[s]] === true || s === saved);

/** Category cards for the homepage block: none unless the block is on, then only switched-on categories. */
export const homepageCategories = <T extends { homepage_enabled?: boolean | null }>(flags: Flags, categories: T[]): T[] =>
  flags[SHOP_BY_CATEGORY_FLAG] === true ? categories.filter((c) => c.homepage_enabled === true) : [];

/** Categories a seller may pick; the product's saved category stays selectable. */
export const sellerCategoryOptions = <T extends { id: string; is_active?: boolean | null; homepage_enabled?: boolean | null }>(
  categories: T[],
  savedId?: string | null,
): T[] => categories.filter((c) => (!!savedId && c.id === savedId) || (c.is_active !== false && c.homepage_enabled === true));
