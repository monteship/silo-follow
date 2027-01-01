"""Pack the plugin for Silo's "Manual install": dist/follow-<version>.zip"""

import pathlib
import re
import zipfile

root = pathlib.Path(__file__).parent
version = re.search(r'^version: "(.+)"', (root / "follow/info.yaml").read_text(encoding="utf-8"), re.M)[1]
target = root / f"dist/follow-{version}.zip"
target.parent.mkdir(exist_ok=True)
with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as z:
    for file in sorted((root / "follow").rglob("*")):
        if file.is_file() and file.name != "helper.key":
            z.write(file, file.relative_to(root).as_posix())
print(target)
