import SharedSync.Replicas

/-!
# 端末とサーバーが、同じコードで読むこと

共有サーバーは、このリポジトリのファイルの写しで教材を検査し、AI の提案を当てる。`GET /contract` は、その写しのうち
実行される 112 個のファイルの中身の指紋を返し、`scripts/check-collaboration-server.mjs` が配布するコミットと比べる。

ここでは、指紋がすべて一致したときに実行されるコードも同じだと言える条件を書く。条件は、契約のファイルが読み込む
先も契約に入っていること (`Closed`)。契約の外に、名前を渡すだけのファイル (`index.ts` など) が残っていると、指紋が
すべて一致したままサーバーと端末が別のコードを動かせる (`Bugs.lean` の `barrel_outside_contract_drifts`)。

本物の契約でこの条件を確かめるのが `apps/desktop/src/features/collaboration/server-contract.test.ts`。契約の外を通る
名前は、行き着くファイルを `server-contract.json` に固定する。固定したものを `contract` に含めて読む。
-/

namespace SharedSync.Contract

/-- ファイル 1 つ。`body` は中身、`imports` は読み込む先。読み込む先も中身から決まる。 -/
structure Source where
  body : Nat
  imports : List Nat
  deriving DecidableEq, Repr

/-- コード全体。ファイルの番号から中身を引く。 -/
abbrev Program := Nat → Source

/-- `entry` から `depth` 段たどって実行される中身の列。 -/
def code (p : Program) : Nat → Nat → List Nat
  | 0, _ => []
  | depth + 1, entry => (p entry).body :: (p entry).imports.flatMap (code p depth)

/-- 契約のファイルが読み込む先は、すべて契約にある。 -/
def Closed (p : Program) (contract : List Nat) : Prop :=
  ∀ f ∈ contract, ∀ g ∈ (p f).imports, g ∈ contract

/-- 契約のファイルの指紋が、端末とサーバーですべて一致する。 -/
def Matches (p q : Program) (contract : List Nat) : Prop :=
  ∀ f ∈ contract, p f = q f

/-- 契約が閉じていて指紋がすべて一致すれば、契約のどのファイルから始めても、実行されるコードは同じ。 -/
theorem matching_contract_same_code {p q : Program} {contract : List Nat} (closed : Closed p contract)
    (same : Matches p q contract) (depth : Nat) : ∀ entry ∈ contract, code p depth entry = code q depth entry := by
  induction depth with
  | zero => intro _ _; rfl
  | succ depth ih =>
    intro entry hentry
    have hsame := same entry hentry
    simp only [code, ← hsame]
    congr 1
    have : ∀ l : List Nat, (∀ g ∈ l, g ∈ contract) → l.flatMap (code p depth) = l.flatMap (code q depth) := by
      intro l hl
      induction l with
      | nil => rfl
      | cons g rest ihl =>
        simp only [List.flatMap_cons]
        rw [ih g (hl g (by simp)), ihl (fun x hx => hl x (by simp [hx]))]
    exact this _ (closed entry hentry)

/--
端末とサーバーの文書が同じになる条件をまとめたもの。契約が閉じて一致し、端末が自分だけの変更をせず、送信待ちが
空なら、取り寄せた後に端末が見せる文書は、サーバーが見る文書と同じ。`document` はコードと事実から文書を作る。
-/
theorem idle_device_shows_server_document {Document : Type} (document : List Nat → List Nat → Document)
    (order_free : ∀ c a b, (∀ f, f ∈ a ↔ f ∈ b) → document c a = document c b)
    {device server : Program} {contract : List Nat} (closed : Closed device contract)
    (same : Matches device server contract) {entry : Nat} (hentry : entry ∈ contract) (depth : Nat)
    {r : Replicas.Rules} (hr : r.privateCleanup = false) {w w' : Replicas.World} (h : Replicas.Reachable r w) {d : Nat}
    (idle : (w.devices d).outbox = []) (hs : Replicas.step r w (.sync d) = some w') :
    document (code device depth entry) (w'.devices d).has = document (code server depth entry) w'.server := by
  rw [matching_contract_same_code closed same depth entry hentry]
  exact order_free _ _ _ (Replicas.idle_sync_agrees hr h idle hs)

end SharedSync.Contract
