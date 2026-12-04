#!/usr/bin/env python3
"""Mechanical helpers for my-review. Pure file processing, no network, no git writes.

  check   <agent.json> <worktree>           moves findings with a bad location to `unproven`; warns on missing quotes
  combine <out.json> <A.json> [<B.json>] [--dups dups.json]
                                            merge reviewer outputs; prefixes finding ids with the file's letter;
                                            dups.json is [[keepId, dropId], ...] for the same issue found twice
  strip   <merged.json> <out.json>          what the validator gets: id, severity, type, location, comment, fix
  apply   <merged.json> <final.json> [<C.json>]
                                            no C.json: Basic (unvalidated). With C.json: apply its verdicts
  digest  <final.json>                      one line per finding
"""
import json
import os
import re
import sys

SEV = ["Blocker", "Improvement", "Consider"]


def load(p):
    with open(p) as f:
        return json.load(f)


def dump(obj, p):
    with open(p, "w") as f:
        json.dump(obj, f, indent=1)


def parse_loc(loc):
    m = re.match(r"^(.*?):(\d+)(?:-(\d+))?$", (loc or "").strip())
    if not m:
        return None, 0, 0
    return m.group(1), int(m.group(2)), int(m.group(3) or m.group(2))


def squash(s):
    return re.sub(r"\s+", " ", s)


def cmd_check(path, wt):
    d = load(path)
    keep, moved, warned = [], [], []
    for f in d.get("findings", []):
        rel, _, hi = parse_loc(f.get("location"))
        fp = os.path.join(wt, rel) if rel else None
        text, reason = "", None
        missing = [k for k in ("id", "severity", "type", "location", "comment") if not f.get(k)]
        if missing or f.get("severity") not in SEV:
            reason = f"malformed finding (missing {', '.join(missing) or 'a valid severity'})"
        elif not fp or not os.path.isfile(fp):
            reason = "cited file does not exist in the worktree"
        else:
            text = open(fp, errors="replace").read()
            n = text.count("\n") + 1
            if hi > n:
                reason = f"cited line {hi} is past the end of the file ({n} lines)"
        if reason:
            d.setdefault("unproven", []).append({
                "suspicion": (f.get("comment") or "")[:200], "location": f.get("location", ""),
                "tried": "mechanical check", "why_unconfirmed": reason})
            moved.append(f.get("id", "?"))
            continue
        snippets = [s for s in re.findall(r"`([^`]+)`", f.get("comment", ""))
                    if len(s) >= 10 and re.search(r"[(){}=;.<>\[\]]", s)]
        if snippets and not any(squash(s) in squash(text) for s in snippets):
            f["check_warning"] = "no quoted code found in the cited file"
            warned.append(f["id"])
        keep.append(f)
    d["findings"] = keep
    dump(d, path)
    print(f"checked {len(keep) + len(moved)}: moved to unproven {moved or '-'}; warnings {warned or '-'}")


def cmd_combine(out, *args):
    files, dups, it = [], [], iter(args)
    for a in it:
        if a == "--dups":
            dups = load(next(it))
        else:
            files.append(a)
    merged = {"findings": [], "unproven": [], "cleared_leaves": [], "needs_eyes": [], "log": []}
    for p in files:
        letter = os.path.splitext(os.path.basename(p))[0].upper()
        d = load(p)
        for f in d.get("findings", []):
            f["id"] = f"{letter}-{f['id']}"
            f["agreement"] = [letter]
            merged["findings"].append(f)
        for k in ("unproven", "cleared_leaves", "needs_eyes", "log"):
            merged[k] += d.get(k, [])
    by_id = {f["id"]: f for f in merged["findings"]}
    for keep, drop in dups:
        if keep in by_id and drop in by_id and keep != drop:
            by_id[keep]["agreement"] = sorted(set(by_id[keep]["agreement"] + by_id[drop]["agreement"]))
            merged["findings"].remove(by_id[drop])
    dump(merged, out)
    print(f"{len(merged['findings'])} findings merged")


def cmd_strip(src, out):
    keys = ("id", "severity", "type", "location", "comment", "fix")
    dump([{k: f.get(k) for k in keys} for f in load(src)["findings"]], out)
    print("stripped")


def first_sentence(text):
    return re.split(r"(?<=[.?!])\s", (text or "").strip(), maxsplit=1)[0][:200]


def cmd_apply(merged_p, final_p, c_p=None):
    m = load(merged_p)
    fin = {"validated": False, "rejected": 0, "findings": [], "unproven": list(m["unproven"]),
           "cleared_leaves": list(m["cleared_leaves"]), "needs_eyes": list(m["needs_eyes"]), "log": list(m["log"])}
    if not c_p:
        fin["findings"] = list(m["findings"])
    else:
        c = load(c_p)
        fin["validated"] = True
        verdicts = {v["id"]: v for v in c.get("verdicts", [])}
        for f in m["findings"]:
            v = verdicts.get(f["id"])
            if v is None:
                fin["unproven"].append({"suspicion": first_sentence(f.get("comment")), "location": f.get("location", ""),
                                        "tried": "-", "why_unconfirmed": "the validator returned no verdict"})
            elif v["verdict"] == "rejected":
                fin["rejected"] += 1
            elif v["verdict"] == "unproven":
                fin["unproven"].append({"suspicion": first_sentence(f.get("comment")), "location": f.get("location", ""),
                                        "tried": v.get("tried", "-"), "why_unconfirmed": v.get("reason", "-")})
            else:
                f["evidence"] = {"tier": v["tier"], "refs": v.get("refs", [])} if v.get("tier") else None
                for k in ("severity", "comment", "fix"):
                    if v.get(k):
                        f[k] = v[k]
                fin["findings"].append(f)
        for i, nf in enumerate(c.get("new_findings", []), 1):
            nf["id"], nf["agreement"] = f"C-N{i}", ["C"]
            fin["findings"].append(nf)
        fin["unproven"] += c.get("unproven", [])
        fin["needs_eyes"] += c.get("needs_eyes", [])
        leaves = {x["path"]: x for x in fin["cleared_leaves"]}
        leaves.update({x["path"]: x for x in c.get("cleared_leaves", [])})
        fin["cleared_leaves"] = list(leaves.values())
        fin["log"] += c.get("log", [])
    seen = {}
    for e in fin["log"]:
        seen[e["id"]] = e
    fin["log"] = list(seen.values())
    fin["findings"].sort(key=lambda f: SEV.index(f["severity"]))
    dump(fin, final_p)
    print(f"final: {len(fin['findings'])} findings, {len(fin['unproven'])} unproven, "
          f"{fin['rejected']} rejected, validated={fin['validated']}")


def cmd_digest(final_p):
    fin = load(final_p)
    for f in fin["findings"]:
        tier = (f.get("evidence") or {}).get("tier", "-")
        warn = f"  [{f['check_warning']}]" if f.get("check_warning") else ""
        print(f"{f['id']:<6} {f['severity']:<11} {f['type']:<12} {f['location']:<28} {tier}{warn}")
    print(f"unproven {len(fin['unproven'])} · cleared leaves {len(fin['cleared_leaves'])} · "
          f"needs eyes {len(fin['needs_eyes'])} · rejected {fin['rejected']} · validated {fin['validated']}")


CMDS = {"check": cmd_check, "combine": cmd_combine, "strip": cmd_strip, "apply": cmd_apply, "digest": cmd_digest}

if __name__ == "__main__":
    if len(sys.argv) < 3 or sys.argv[1] not in CMDS:
        sys.exit(__doc__)
    CMDS[sys.argv[1]](*sys.argv[2:])
