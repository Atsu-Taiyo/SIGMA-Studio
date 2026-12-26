# 構造式のひな形

[辞書](../apps/desktop/src/features/chemistry/catalog.ts) には図と独立に分子式と電荷を記録する。イオンの符号は電荷欄に分け、高分子は繰り返し単位ひとつの組成を書く。同じ物質の電子式や全原子を示す図は別のひな形として選べる。[名前と別名](../apps/desktop/src/lib/i18n/dictionaries/chemical-names.ts) は日本語名、英語名、別名の順で、表示言語にかかわらず検索できる。

## 照合に使った資料

- 各項目の `cid` は米国国立医学図書館の PubChem Compound ID。分子式、形式電荷、結合関係は [PubChem PUG REST](https://pubchem.ncbi.nlm.nih.gov/pug_rest/PUG_REST.html) の `MolecularFormulaNoCharge`、`Charge`、`ConnectivitySMILES` で確認した。[フェノール、サリチル酸、アスピリンの照合例](https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/cid/996,338,2244/property/Title,MolecularFormulaNoCharge,ConnectivitySMILES,Charge/CSV) と同じ方法で、CID をカンマで区切って照合できる。アプリとテストはネットワークを使わない。
- 鎖状糖は [OpenStax Organic Chemistry 25.4](https://openstax.org/books/organic-chemistry/pages/25-4-configurations-of-the-aldoses) のフィッシャー投影に合わせた。PubChem の環状表現から立体配置を推測せず、アルデヒド基を上にして C2 から C5 の OH の側を読む。アミノ酸と乳酸は結合だけを示し、鏡像異性体は区別しない。
- ポリエチレン、ポリプロピレン、ポリ塩化ビニルは [Portland Community College, Polymers](https://chem.libretexts.org/Courses/Portland_Community_College/CH106%3A_Allied_Health_Chemistry_III/02%3A_Alkenes_and_Alkynes/2.05%3A_Polymers) と照合した。両端の線は隣の単位への結合で、端に炭素を足さない。
- 電子式は [OpenStax Chemistry 2e 7.3](https://openstax.org/books/chemistry-2e/pages/7-3-lewis-symbols-and-structures) の共有電子対と非共有電子対の考え方を使う。水素との共有電子対は中心原子側で一度だけ数える。

## 追加時の確認

[辞書テスト](../apps/desktop/src/features/chemistry/catalog.test.ts) は原子団を個別の原子と結合に展開し、原子価、電荷の合計、組成を検査する。分子式だけでは異性体を区別できないので、置換位置や立体配置も資料の構造と見比べる。新しい原子団は展開規則も追加する。

### 環状糖

[OpenStax 25.5](https://openstax.org/books/organic-chemistry/pages/25-5-cyclic-structures-of-monosaccharides-anomers) の D-グルコピラノースを基準に、C5 の CH₂OH は上、C2・3・4 の OH は順に下・上・下。C1 は α が下、β が上。手前の C2–C3 を太線にする。β-D-フルクトフラノースでは C2 の OH と C5 の CH₂OH が同じ側になる。

[OpenStax 25.8](https://openstax.org/books/organic-chemistry/pages/25-8-disaccharides) に従いマルトースは α(1→4)、スクロースは α(1↔2)β。後者のフルクトースは左右と置換基の上下を同時に逆にして示す。セルロースは β(1→4) で連なる無水グルコース残基を1個ずつ括る。鎖状グルコースは従来のまま残す。

### 立体結合

![アラニンの立体結合。中央の炭素からNH₂が手前、Hが奥](chemical-alanine.png)

単結合の `style` を `wedge`（手前）、`hashed`（奥）、`bold`（太線）から選ぶ。くさびは `from` が細い端。描き始めた原子を細い端にし、「向き反転」で両端を交換する。通常の線は指定を省く。

β-D-グルコピラノースのいす形（⁴C₁）は [OpenStax 25.5](https://openstax.org/books/organic-chemistry/pages/25-5-cyclic-structures-of-monosaccharides-anomers) と照合した。C1からC4までのOHは順に上・下・上・下、C5のCH₂OHは上で、いずれもエクアトリアル位にある。

アラニンの作図例では NH₂、COOH、CH₃、H の順に優先順位が下がる。NH₂を下、COOHを右、CH₃を左に置くと、Hを奥にした図は反時計回りで [L体（S）](https://pubchem.ncbi.nlm.nih.gov/compound/5950)。NH₂とHの手前と奥を入れ替えると [D体（R）](https://pubchem.ncbi.nlm.nih.gov/compound/71080) になる。
