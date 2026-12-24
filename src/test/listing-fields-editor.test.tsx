import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import ListingFieldsEditor from "@/components/product/ListingFieldsEditor";
import { emptyListingFields, type ListingFields } from "@/lib/listingSections";

const open = (props: Partial<React.ComponentProps<typeof ListingFieldsEditor>> = {}) =>
  render(
    <ListingFieldsEditor
      value={emptyListingFields()}
      onChange={() => {}}
      currency="SYP"
      {...props}
    />,
  );

describe("ListingFieldsEditor", () => {
  it("offers only the section picker on the owner's platform form", () => {
    open({ showSection: true });
    expect(screen.getByText("قسم المنتج")).toBeInTheDocument();
    expect(screen.queryByText("حالة المنتج")).not.toBeInTheDocument();
    expect(screen.queryByText("موقع المنتج")).not.toBeInTheDocument();
  });

  it("renders nothing on the seller form while the product is a plain new item", () => {
    const { container } = open({ showSection: false });
    expect(container).toBeEmptyDOMElement();
  });

  it("still shows the wholesale price fields when the product sits in the wholesale section", () => {
    const value: ListingFields = { ...emptyListingFields(), listing_section: "wholesale" };
    open({ showSection: false, value });
    expect(screen.getByLabelText("سعر الجملة للقطعة (ل.س)")).toBeInTheDocument();
    expect(screen.queryByText("حالة المنتج")).not.toBeInTheDocument();
    expect(screen.queryByText("موقع المنتج")).not.toBeInTheDocument();
  });
});
