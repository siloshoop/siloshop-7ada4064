// @vitest-environment node
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { Blob as NodeBlob } from 'node:buffer';
const id = (n:number) => `00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
let db:PGlite;
describe('server listing prices and category integrity',()=>{
 beforeAll(async()=>{
  db=new PGlite({fsBundle:new NodeBlob([readFileSync('node_modules/@electric-sql/pglite/dist/pglite.data')]) as unknown as Blob});
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE SCHEMA auth;
   CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT nullif(current_setting('test.uid',true),'')::uuid $$;
   CREATE FUNCTION has_any_admin_role(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT $1='${id(99)}'::uuid $$;
   CREATE FUNCTION is_feature_enabled(text) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
   CREATE TABLE categories(id uuid PRIMARY KEY,parent_id uuid);
   CREATE TABLE subcategories(id uuid PRIMARY KEY,category_id uuid,parent_subcategory_id uuid);
   CREATE TABLE products(id uuid PRIMARY KEY,vendor_id uuid,category_id uuid,subcategory_id uuid,price numeric,is_active boolean DEFAULT true,moderation_status text DEFAULT 'approved',product_type text DEFAULT 'seller',min_order_quantity integer DEFAULT 1,max_order_quantity integer,currency text DEFAULT 'USD');
   CREATE TABLE daily_deals(id uuid,product_id uuid,sale_quantity integer,sold_quantity integer,sale_price numeric,discount_percentage numeric,is_active boolean,start_date timestamptz,end_date timestamptz);
   CREATE TABLE quantity_discounts(product_id uuid,min_quantity integer,discount_percentage numeric);
   CREATE TABLE product_variants(id uuid,product_id uuid,is_active boolean,discount_price numeric,price numeric);
   CREATE TABLE order_items(product_id uuid);`);
  await db.exec(readFileSync('drizzle/migrations/0076_new_used_wholesale_listings.sql','utf8'));
  await db.exec(`INSERT INTO products(id,vendor_id,price) VALUES('${id(1)}','${id(98)}',100);
   INSERT INTO products(id,vendor_id,price,listing_section,wholesale_unit_price,min_order_quantity,wholesale_tiers) VALUES('${id(2)}','${id(98)}',100,'wholesale',80,10,'[{"min_quantity":50,"unit_price":70},{"min_quantity":100,"unit_price":60}]');
   INSERT INTO categories(id) VALUES('${id(10)}'),('${id(11)}');
   INSERT INTO subcategories(id,category_id) VALUES('${id(20)}','${id(10)}');
   INSERT INTO subcategories(id,category_id,parent_subcategory_id) VALUES('${id(21)}','${id(10)}','${id(20)}');
   INSERT INTO subcategories(id,category_id,parent_subcategory_id) VALUES('${id(22)}','${id(10)}','${id(21)}');`);
 },30000);
 afterAll(()=>db?.close());
 it('old products remain New at the saved price',async()=>{
  const r=await db.query<{listing_section:string,regular_unit:string}>(`SELECT p.listing_section,lp.regular_unit FROM products p, LATERAL line_pricing(p.id,100,1)lp WHERE p.id='${id(1)}'`);
  expect(r.rows[0].listing_section).toBe('new'); expect(Number(r.rows[0].regular_unit)).toBe(100);
 });
 for(const [qty,price] of [[10,80],[50,70],[100,60]]) it(`quotes ${qty} wholesale units at ${price} per unit`,async()=>{
  const r=await db.query<{unit_price:string,line_total:string}>(`SELECT * FROM quote_listing_price('${id(2)}',${qty})`);
  expect(Number(r.rows[0].unit_price)).toBe(price); expect(Number(r.rows[0].line_total)).toBe(qty*price);
 });
 it('rejects an order quote below wholesale minimum 10',async()=>{
  await expect(db.query(`SELECT * FROM quote_listing_price('${id(2)}',9)`)).rejects.toThrow('INVALID_QUANTITY');
 });
 it('used products cannot have a new condition',async()=>{
  await expect(db.query(`UPDATE products SET listing_section='used' WHERE id='${id(1)}'`)).rejects.toThrow('USED_CONDITION_REQUIRED');
 });
 it('rejects hidden product prices for guests but lets its seller quote it',async()=>{
  await db.exec(`UPDATE products SET is_active=false WHERE id='${id(1)}'`);
  await expect(db.query(`SELECT * FROM quote_listing_price('${id(1)}',1)`)).rejects.toThrow('PRODUCT_UNAVAILABLE');
  await db.exec(`SET test.uid='${id(98)}'`);
  const r=await db.query(`SELECT * FROM quote_listing_price('${id(1)}',1)`); expect(r.rows.length).toBe(1);
  await db.exec(`SET test.uid=''; UPDATE products SET is_active=true WHERE id='${id(1)}'`);
 });
 it('rejects duplicate quantity breakpoints',async()=>{
  await expect(db.query(`UPDATE products SET wholesale_tiers='[{"min_quantity":50,"unit_price":70},{"min_quantity":50,"unit_price":60}]' WHERE id='${id(2)}'`)).rejects.toThrow('INVALID_WHOLESALE_TIERS');
 });
 it('rejects nested category cycles',async()=>{
  await expect(db.query(`UPDATE subcategories SET parent_subcategory_id='${id(22)}' WHERE id='${id(20)}'`)).rejects.toThrow('SUBCATEGORY_CYCLE');
 });
 it('rejects parents from a different main category',async()=>{
  await expect(db.query(`INSERT INTO subcategories(id,category_id,parent_subcategory_id) VALUES('${id(23)}','${id(11)}','${id(20)}')`)).rejects.toThrow('SUBCATEGORY_PARENT_WRONG_CATEGORY');
 });
 it('retains categories with children when deletion is requested',async()=>{
  await expect(db.query(`DELETE FROM categories WHERE id='${id(10)}'`)).rejects.toThrow('CATEGORY_IN_USE');
  await expect(db.query(`DELETE FROM subcategories WHERE id='${id(21)}'`)).rejects.toThrow('CATEGORY_IN_USE');
 });
 it('new order items retain the sold section and condition',async()=>{
  await db.exec(`INSERT INTO order_items(product_id)VALUES('${id(2)}')`);
  const r=await db.query<{listing_section:string,product_condition:string}>(`SELECT * FROM order_items`);
  expect(r.rows[0]).toMatchObject({listing_section:'wholesale',product_condition:'new'});
 });
});
