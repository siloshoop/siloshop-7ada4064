import csv,json,re,uuid,collections,pathlib
D=pathlib.Path(__file__).parent
names=['gifts','Men Clothing','Women Clothing','Kids','Shoes','Bags','Electronics','Furniture','Beauty','Flowers','Sports','Books','Toys','Jewelry','Supermarket','Automotive','Pets','Digital Products','home-appliances','health-personal-care','stationery-office','tools-hardware']
ids=['9ca57521-bcf1-4454-a68d-8f4e7a24d1ed','17a32cde-4982-4cd9-9d79-d78412638cd3','af2fb9ee-4246-4c71-8d57-c228776d47fd','1c5ad4b2-916e-4b06-b883-9d7e11b782f3','b73563cb-6a41-4aa2-a407-75e98d74b4f4','23be47f5-6b95-4b16-82e0-6e69acddae78','44540d1a-69f9-41b6-92b9-e4a0b7cbbd8e','059b8020-eb9b-42ca-92b7-69f01a448944','742fdbfa-54c8-4b05-89c7-0caf8538665e','e4e3e43c-0fbc-4966-82c1-9e1f7d2904e3','858dada4-1656-48c5-a84e-401102d66519','05b5d01b-d57a-49db-b858-977c8c3f5d0c','0cbaaedf-35c2-4e71-955b-6616e4b17167','98dea06e-d7ba-4f55-861f-5fcaac4595f9','5ba8ce7a-5cfd-47cf-8f96-efd03e29d194','d8f4a47e-f945-4282-a268-bcab5c18ed4c','a93762e0-9aa2-47af-81d2-734acc697ebb','cbc5d5df-800a-4d11-a6f2-08b1c626b5a7','b6ca853b-7f02-46bb-8015-1c58a9f53d5b','06e58d7a-d849-490e-86a4-3db5f12c16e2','bcc146ef-e134-4e4c-9b49-c8984378ea76','a74e4235-fd04-40cf-8235-80ec1b6821b1']
ar=['هدايا','أزياء رجالية','أزياء نسائية','الأطفال','الأحذية','الحقائب','الإلكترونيات','المنزل والأثاث','مستحضرات التجميل','ورود','الرياضة والأنشطة الخارجية','الكتب','الألعاب','المجوهرات والإكسسوارات','السوبرماركت','السيارات والدراجات','مستلزمات الحيوانات الأليفة','المنتجات الرقمية','الأجهزة المنزلية','الصحة والعناية الشخصية','القرطاسية ومستلزمات المكتب','العدد والأدوات']
counts=[1,40,41,29,26,18,62,34,26,0,25,18,17,19,26,13,12,0,12,9,9,9]
cats={n:dict(id=i,name=n,name_ar=a,before=b) for n,i,a,b in zip(names,ids,ar,counts)}
existing={};cat=None
for line in (D/'existing-roots.txt').read_text().splitlines():
 if line.startswith('@'):cat=line[1:];continue
 path,ID=line.split('=');existing[(cat,path)]=ID
path_ids=dict(existing); new=[]; groups=[]; seen=set()
normalize=lambda s: re.sub(r'[\u064b-\u0652\u0640]','',s).replace('أ','ا').replace('إ','ا').replace('آ','ا').replace('ة','ه').replace('ى','ي').strip()
for line in (D/'proposed.txt').read_text().splitlines():
 if line.startswith('@'):cat=line[1:];continue
 path,children=line.split(' :: ');parent=None if path=='.' else path_ids[(cat,path)]
 parent_path='' if path=='.' else path+'/'
 children=children.split('; ');groups.append((cat,path,children))
 for ix,name in enumerate(children):
  key=(cat,normalize(name))
  assert key not in seen, key
  seen.add(key)
  full=parent_path+name;ID=str(uuid.uuid5(uuid.NAMESPACE_URL,'siloshop-category-expansion-20261224/'+cat+'/'+full))
  assert (cat,full) not in existing,(cat,full)
  path_ids[(cat,full)]=ID
  new.append(dict(id=ID,category_id=cats[cat]['id'],parent_subcategory_id=parent,name_ar=name,sort_order=1000+ix,is_active=True,depth=full.count('/'),category=cat,path=full))
for depth in sorted({n['depth'] for n in new}):
 with (D/f'level{depth}.csv').open('w',newline='') as f:
  w=csv.writer(f);fields=['id','category_id','parent_subcategory_id','name_ar','sort_order','is_active'];w.writerow(fields)
  for n in new:
   if n['depth']==depth:w.writerow([str(n[k]).lower() if isinstance(n[k],bool) else n[k] for k in fields])
(D/'additions.json').write_text(json.dumps(new,ensure_ascii=False,indent=2)+'\n')
L=['# Silo Shop — Existing category hierarchy audit and proposed additions','','## Scope and safeguards','',f'The audit found **22 existing category records and {sum(counts)} subcategories**. The existing “Flowers / ورود” category is a child of “Gifts / هدايا”, not a new main category. IDs and current parent relationships will be preserved.',f'The proposal adds **{len(new)} subcategories**, for a total of **{sum(counts)+len(new)}**. All additions use the existing subcategories table and parent_subcategory_id, without a hierarchy depth limit. No category record, product, visibility switch, permission or approval rule will be updated.','', 'A finite retail taxonomy cannot literally enumerate every future product. This expansion covers broad retail families and specialized types; the existing owner category editor remains available for future additions. Variants such as color, size, brand and material are not duplicated into taxonomy branches.','', 'Existing overlap (e.g. appliances under Electronics and Home Appliances, or personal-care items in Supermarket and Health) and legacy duplicate labels will not be merged or moved. New appliance and health branches are placed under the dedicated categories. The existing women’s “طقم” category is reused instead of creating another sets parent.','', 'The resulting list exceeds the current single-response limit of 1,000 rows. Only the read paths will be paginated so seller/platform forms, public navigation and search receive the complete same hierarchy. Their fields, appearance, saved values and workflows remain unchanged. No database migration or RLS change is required.','', 'New rows contain Arabic names and reuse the existing no-image icon presentation. No placeholder photos or copied product images are added.','', '## Existing categories and proposed totals','', '| Category (existing Arabic label) | Existing ID | Existing subcategories | Additions | Result |', '|---|---|---:|---:|---:|']
for k in names:
 c=cats[k];a=sum(n['category']==k for n in new);L.append(f"| {k} — {c['name_ar']} | {c['id']} | {c['before']} | {a} | {c['before']+a} |")
L+=['','## Existing first-level subcategory parents (unchanged)','']
for k in names:
 roots=[p for (c,p) in existing if c==k and '/' not in p];L.append(f"- **{k} / {cats[k]['name_ar']}**: "+('؛ '.join(roots) if roots else 'No existing subcategories.'))
L+=['','## Exact additions and parent relationships','','`[main category]` means a first-level subcategory directly under that existing main category. Slashes in parent paths denote existing or proposed nested subcategories; each row is inserted under the last named parent, never a different main category.','']
for k in names:
 L+=['',f"### {k} — {cats[k]['name_ar']}",'','| Parent path | Missing subcategories to add |','|---|---|']
 for c,p,ch in groups:
  if c==k:L.append('| '+('[main category]' if p=='.' else p.replace('/',' → '))+' | '+'؛ '.join(ch)+' |')
L+=['','## Before-and-after verification','', '- Compare full saved rows of all original categories and subcategories; no changes are permitted.','- Compare products, feature flags, orders, RLS/policy definitions and Supplier Monitor settings before and after.','- Check no missing parents, cross-category parents, cycles or new duplicate siblings.','- Check a nested electronics path in seller add/edit forms, category browser and search, without saving a real product.','- Run pagination and arbitrary-depth hierarchy tests and read the latest TypeScript check.']
(D/'report.md').write_text('\n'.join(L)+'\n')
print('Proposed',len(new),'Existing',sum(counts),'Result',sum(counts)+len(new),'depths',collections.Counter(n['depth'] for n in new))
