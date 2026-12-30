"""Downloads the compared models (pinned versions, checked) and the handgun clips (2.2 GB): python fetch_models.py <media folder> [--clips]"""
import hashlib
import subprocess
import sys
import zipfile
from pathlib import Path

HF = "https://huggingface.co/{}/resolve/{}/{}"
MODELS = {
    "connect-t1.onnx": ("ECE-Software/connect-t1-weapon-fp32", "c7a093b53e59ce25abac9d35aa4fc1122915832f", "model.onnx", "d300e36bb5c1939e0ca0717e7523fcee93d8a4cb502ec407e21f596d26935068"),
    "tiny-small.onnx": ("tinylens/weapon-detector-small", "fdc931a209472ba4cbd4e5653205b9a1f70c5f61", "onnx/model.onnx", "2a59119d9dc0ed618dc676c43c2b06a1f7f45b0573459cd5a7fe4c5078053dc9"),
    "tiny-base.onnx": ("tinylens/weapon-detector-base", "9ebd934f0dbc3983151bc81be527d84434e96424", "onnx/model.onnx", "bcafbf8fab9ed80766ebae38980bb587162c8cf8db5c5e8c6b3a85a365879018"),
    "o365-s.onnx": ("onnx-community/dfine_s_obj365-ONNX", "a61e4cdfe4f9d3188a305d91e37dbf38688ffbb8", "onnx/model.onnx", "372feaa33ac6ba67d7df8589628f6abc395b3c6981c4edc70dfcfe2949751120"),
    "o365-l.onnx": ("onnx-community/dfine_l_obj365-ONNX", "32323e9a0c74b22803a2ad5b315a8fed61801e6a", "onnx/model.onnx", "cd0dfa92a2e0e2ab3d4a7c2e6252ebc094aa77b67f2f9dc1a010dd350a9a2f3e"),
}
CLIPS = ("https://zenodo.org/api/records/15387426/files/Gun_Action_Recognition_Dataset.zip/content", "1bcf357dc857f6784821c6dc3111c058")


def get(url: str, to: Path, kind: str, want: str) -> None:
    def ok() -> bool:
        with open(to, "rb") as f:
            return hashlib.file_digest(f, kind).hexdigest() == want
    if not (to.exists() and ok()):
        subprocess.run(["curl", "-sfL", "-C", "-", "--retry", "20", "--retry-all-errors", "-o", str(to), url], check=True)
        if not ok():
            sys.exit(f"{to.name}: checksum differs, delete it and try again")
    print(to.name, "ok", flush=True)


media = Path(sys.argv[1])
(media / "models").mkdir(parents=True, exist_ok=True)
for name, (repo, version, file, sha) in MODELS.items():
    get(HF.format(repo, version, file), media / "models" / name, "sha256", sha)
if "--clips" in sys.argv:
    (media / "fresh").mkdir(exist_ok=True)
    get(CLIPS[0], media / "fresh" / "uclm.zip", "md5", CLIPS[1])
    zipfile.ZipFile(media / "fresh" / "uclm.zip").extractall(media / "fresh" / "uclm")
