import SharedSync.Trace

/-- `check-trace <記録>...`: 実装の記録を、証明に使った模型でなぞる。1 つでも崩れたら終了コード 1。 -/
def main (args : List String) : IO UInt32 := do
  if args.isEmpty then
    IO.eprintln "使い方: check-trace <trace.jsonl>..."
    return 2
  let mut failed := false
  for file in args do
    match SharedSync.Trace.check (← IO.FS.readFile file) with
    | .ok (events, devices) => IO.println s!"ok {file}: {events} 件の動き、{devices} 台"
    | .error message =>
      IO.eprintln s!"NG {file}: {message}"
      failed := true
  return if failed then 1 else 0
