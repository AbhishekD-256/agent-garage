#!/usr/bin/env python3
"""PR metadata and trust decision for my-review.

Usage: python3 pr_meta.py <pr number|url> <out.json>
Writes the full gh JSON (title, body, commits, files...) to out.json and prints KEY=value lines:
TITLE BASE HEAD TRUST (auto|ask) REASONS. Read-only: calls `gh pr view` only.
"""
import json
import re
import subprocess
import sys

RISKY = re.compile(
    r"(^|/)(package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|\.npmrc|\.yarnrc(\.yml)?)$"
    r"|^\.github/|(^|/)(\.circleci/|\.gitlab-ci\.yml|Jenkinsfile)"
)
TRUSTED = {"OWNER", "MEMBER", "COLLABORATOR"}


def main(pr, out):
    fields = "number,title,body,baseRefName,headRefName,isCrossRepository,files,commits"
    try:
        j = json.loads(subprocess.check_output(["gh", "pr", "view", pr, "--json", fields], text=True))
    except subprocess.CalledProcessError:
        sys.exit(f"gh could not read PR {pr}. Check the number or link, and `gh auth status`.")
    try:  # `gh pr view` has no author association field; an unknown value counts as untrusted
        j["authorAssociation"] = subprocess.check_output(
            ["gh", "api", f"repos/{{owner}}/{{repo}}/pulls/{j['number']}", "--jq", ".author_association"],
            text=True, stderr=subprocess.DEVNULL).strip() or "UNKNOWN"
    except subprocess.CalledProcessError:
        j["authorAssociation"] = "UNKNOWN"
    with open(out, "w") as f:
        json.dump(j, f, indent=1)
    reasons = []
    if j.get("isCrossRepository"):
        reasons.append("fork")
    if j.get("authorAssociation") not in TRUSTED:
        reasons.append(f"author is {j.get('authorAssociation')}")
    risky = [x["path"] for x in j.get("files", []) if RISKY.search(x["path"])]
    if risky:
        reasons.append("touches " + ", ".join(risky[:5]) + (" ..." if len(risky) > 5 else ""))
    print(f"TITLE={j['title']}")
    print(f"BASE={j['baseRefName']}")
    print(f"HEAD={j['headRefName']}")
    print(f"TRUST={'ask' if reasons else 'auto'}")
    print(f"REASONS={'; '.join(reasons) or '-'}")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(*sys.argv[1:])
