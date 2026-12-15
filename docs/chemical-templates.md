# 構造式のひな形

[辞書](../apps/desktop/src/features/chemistry/catalog.ts) には図と独立に分子式と電荷を記録する。イオンの符号は電荷欄に分け、高分子は繰り返し単位ひとつの組成を書く。同じ物質の電子式や全原子を示す図は別のひな形として選べる。[名前と別名](../apps/desktop/src/lib/i18n/dictionaries/chemical-names.ts) は日本語名、英語名、別名の順で、表示言語にかかわらず検索できる。

## 照合に使った資料

- 各項目の `cid` は米国国立医学図書館の PubChem Compound ID。分子式、形式電荷、結合関係は [PubChem PUG REST](https://pubchem.ncbi.nlm.nih.gov/pug_rest/PUG_REST.html) の `MolecularFormulaNoCharge`、`Charge`、`ConnectivitySMILES` で確認した。[フェノール、サリチル酸、アスピリンの照合例](https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/cid/996,338,2244/property/Title,MolecularFormulaNoCharge,ConnectivitySMILES,Charge/CSV) と同じ方法で、CID をカンマで区切って照合できる。アプリとテストはネットワークを使わない。
- 鎖状糖は [OpenStax Organic Chemistry 25.4](https://openstax.org/books/organic-chemistry/pages/25-4-configurations-of-the-aldoses) のフィッシャー投影に合わせた。PubChem の環状表現から立体配置を推測せず、アルデヒド基を上にして C2 から C5 の OH の側を読む。アミノ酸と乳酸は結合だけを示し、鏡像異性体は区別しない。
- ポリエチレン、ポリプロピレン、ポリ塩化ビニルは [Portland Community College, Polymers](https://chem.libretexts.org/Courses/Portland_Community_College/CH106%3A_Allied_Health_Chemistry_III/02%3A_Alkenes_and_Alkynes/2.05%3A_Polymers) と照合した。両端の線は隣の単位への結合で、端に炭素を足さない。
- 電子式は [OpenStax Chemistry 2e 7.3](https://openstax.org/books/chemistry-2e/pages/7-3-lewis-symbols-and-structures) の共有電子対と非共有電子対の考え方を使う。水素との共有電子対は中心原子側で一度だけ数える。

## 追加時の確認

[辞書テスト](../apps/desktop/src/features/chemistry/catalog.test.ts) は原子団を個別の原子と結合に展開し、原子価、電荷の合計、組成を検査する。分子式だけでは異性体を区別できないので、置換位置や立体配置も資料の構造と見比べる。新しい原子団は展開規則も追加する。
