/- One hit, no drag, document change, or second gesture. The picture is already
   available. A frame can be sampled after any number of React commits. -/
namespace Selection

inductive Surface where
  | preview | loading | editor
  deriving DecidableEq

structure State where
  surface : Surface
  requested : Bool
  selected : Bool
  samePicture : Bool
  sameOrigin : Bool
  deriving DecidableEq

def initial : State := ⟨.preview, false, false, true, true⟩

/-- How the page replaces its preview. The old dynamic fallback, unconditional
    WebGL switch for a stale still and extra band transform are representable. -/
structure Handoff where
  editorReady : Bool
  replacePicture : Bool
  insetBand : Bool
  deriving DecidableEq

def mount (s : State) (h : Handoff) : State :=
  { s with surface := if h.editorReady then .editor else .loading
           samePicture := s.samePicture && !h.replacePicture
           sameOrigin := s.sameOrigin && !h.insetBand }

def selectionOnly : Handoff :=
  { editorReady := true, replacePicture := false, insetBand := false }

inductive Event where
  | down | up | resolve | wait

/-- The native handoff mounts the editor on press. Release posts a point
    request. Its handler commits selectedIds. Repeated or early events do
    nothing. A plain selection neither requests a new picture nor moves it. -/
def step (s : State) : Event → State
  | .down => if s.surface = .preview then mount s selectionOnly else s
  | .up => if s.surface == .editor && !s.selected then { s with requested := true } else s
  | .resolve => if s.requested then { s with requested := false, selected := true } else s
  | .wait => s

structure Frame where
  picture : Bool
  aligned : Bool
  selected : Bool
  box : Bool
  handles : Bool
  deriving DecidableEq

/-- ShapeBody and SelectionBox read the same committed selection. The box
    owns all handles appropriate to the particular shape (including point-only). -/
def paint (s : State) : Frame :=
  let editor := decide (s.surface = .editor)
  let box := editor && s.selected
  ⟨s.surface != .loading && s.samePicture, s.sameOrigin, s.selected, box, box⟩

def before : Frame := ⟨true, true, false, false, false⟩
def complete : Frame := ⟨true, true, true, true, true⟩

/-- Project away the pending request, which makes no visible change. -/
inductive View where
  | preview | waiting | selected
  deriving DecidableEq

def view (s : State) : View :=
  if s.selected then .selected else if s.surface = .editor then .waiting else .preview

def waiting := step initial .down
def pending := step waiting .up
def committed := step pending .resolve

def representative : View → State
  | .preview => initial
  | .waiting => waiting
  | .selected => committed

/-- Sampling may miss the waiting state entirely. -/
def next : View → List View
  | .preview => [.preview, .waiting, .selected]
  | .waiting => [.waiting, .selected]
  | .selected => [.selected]

def invariant (s : State) : Prop :=
  s = initial ∨ s = waiting ∨ s = pending ∨ s = committed

theorem preserves {s : State} (h : invariant s) (e : Event) :
    invariant (step s e) ∧ view (step s e) ∈ next (view s) := by
  rcases h with rfl | rfl | rfl | rfl <;> cases e <;>
    simp [invariant, initial, waiting, pending, committed, step, mount, selectionOnly, view, next]

theorem reachable (events : List Event) : invariant (events.foldl step initial) := by
  suffices ∀ s, invariant s → invariant (events.foldl step s) from this initial (.inl rfl)
  induction events with
  | nil => exact fun _ h => h
  | cons e es ih => exact fun _ h => ih _ (preserves h e).1

/-- At every prefix, the frame equals the original or the whole selection.
    The observable projection exported for Electron also preserves the frame. -/
theorem noFlicker (events : List Event) :
    let s := events.foldl step initial
    (paint s = before ∨ paint s = complete) ∧ paint s = paint (representative (view s)) := by
  generalize hs : events.foldl step initial = s
  have h := reachable events
  rw [hs] at h
  rcases h with rfl | rfl | rfl | rfl <;> decide

/-- Frames may be separated by arbitrarily many internal events. Once
    selected, every continuation stays selected (the final row of next). -/
theorem sampledTransition (prefixEvents between : List Event) :
    let s := prefixEvents.foldl step initial
    view (between.foldl step s) ∈ next (view s) := by
  have trans : ∀ a b c : View, b ∈ next a → c ∈ next b → c ∈ next a := by
    intro a b c
    cases a <;> cases b <;> cases c <;> simp [next]
  suffices ∀ s, invariant s → view (between.foldl step s) ∈ next (view s) from
    this _ (reachable prefixEvents)
  induction between with
  | nil =>
    intro s _
    change view s ∈ next (view s)
    cases view s <;> simp [next]
  | cons e es ih =>
    intro s h
    exact trans _ _ _ (preserves h e).2 (ih _ (preserves h e).1)

/-- All edges checked by Electron have actual event witnesses. This catches
    an over-permissive export (especially a return to preview). -/
theorem realizable (a b : View) (allowed : b ∈ next a) :
    ∃ events : List Event, events.foldl step (representative a) = representative b := by
  cases a <;> cases b <;> simp [next] at allowed <;>
    first | exact ⟨[], rfl⟩ | exact ⟨[.down], rfl⟩ | exact ⟨[.up, .resolve], rfl⟩
          | exact ⟨[.down, .up, .resolve], rfl⟩

theorem clickCompletes : paint ([Event.down, .up, .resolve].foldl step initial) = complete := by
  decide

/-- Before the release, keeping the original frame requires all three fixes. -/
theorem mountStable (h : Handoff) : paint (mount initial h) = before ↔ h = selectionOnly := by
  rcases h with ⟨ready, redraw, inset⟩
  cases ready <;> cases redraw <;> cases inset <;> decide

end Selection
