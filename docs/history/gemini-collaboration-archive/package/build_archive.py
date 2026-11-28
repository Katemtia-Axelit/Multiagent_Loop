from pathlib import Path
import base64, tarfile, io, hashlib, zipfile

root = Path(__file__).resolve().parent.parent
pkg = root / "package"
src = pkg / "source_documents"
baseline = pkg / "context" / "AGENT_MODULAR_DEVELOPMENT_CONFIRMED_BASELINE_20261120.md"
archive_b64 = root / "source_archive.tar.gz.b64"
mapping = {
 "gemini_collab_04_V0.1_first_round_review.txt": "01_V0.1_Gemini_第一轮独立架构审查.txt",
 "gemini_collab_03_V0.2_second_round_review.txt": "02_V0.2_Gemini_第二轮工程化审查.txt",
 "gemini_collab_02_V0.3_finalization_discussion.txt": "03_V0.3_提交给Gemini的最终磋商材料.txt",
 "gemini_collab_01_V1.0_final_decision.txt": "04_V1.0_最终裁决与正式协议.txt",
}
expected = {
 "01_V0.1_Gemini_第一轮独立架构审查.txt": "4bc190e350d7fe0ae95a4cafdf6de2a540c2b0db5e36b162a0ab4d0feca67289",
 "02_V0.2_Gemini_第二轮工程化审查.txt": "214a91c115770b00b9765ccedadd3f6e0a3887e9709811efffbedd81add275d6",
 "03_V0.3_提交给Gemini的最终磋商材料.txt": "b39e668fed926854338a604c194effc3d2c11f0287c31ffe96a4d308d46ff59a",
 "04_V1.0_最终裁决与正式协议.txt": "3c6f680f44a00139bbe1e2a21b8c45fd41a9e54bf5ecacd63ca013642a36e97b",
}
src.mkdir(parents=True, exist_ok=True)
raw = base64.b64decode(archive_b64.read_bytes())
with tarfile.open(fileobj=io.BytesIO(raw), mode="r:gz") as tf:
    for m in tf.getmembers():
        if not m.isfile(): continue
        data = tf.extractfile(m).read()
        if m.name == "SOURCE_MANIFEST.md":
            (pkg / "SOURCE_MANIFEST_ORIGINAL.md").write_bytes(data)
        elif m.name in mapping:
            (src / mapping[m.name]).write_bytes(data)
for name, digest in expected.items():
    actual = hashlib.sha256((src / name).read_bytes()).hexdigest()
    if actual != digest: raise RuntimeError("Source SHA256 mismatch: " + name)
if not baseline.is_file(): raise FileNotFoundError(str(baseline))
bh = hashlib.sha256(baseline.read_bytes()).hexdigest()
if bh != "c4da39d929f35232ca04f5c9adcb16a4fa6c903c88881adf412a278bfdaeb63c":
    raise RuntimeError("217-line baseline SHA256 mismatch")
lines = [
 "# 来源清单", "",
 "四份磋商原件来自当前对话上传；217 行基线来自本机现有文档的只读副本。", "",
]
for name, digest in expected.items(): lines.append("- " + name + " | SHA256 " + digest)
lines += [
 "- context/AGENT_MODULAR_DEVELOPMENT_CONFIRMED_BASELINE_20261120.md | 217 lines | SHA256 " + bh,
 "- V0.1 原始提案《里程碑导向的模块化智能体开发架构（V0.1）》被第一轮审查引用，但当前附件、Library 与已检查本机目录均未找到。",
 "- V0.3 是提交给 Gemini 的磋商材料，不是 Gemini 回答。",
 "- 本归档不代表 Gemini 账号全部聊天历史已导出。",
]
(pkg / "SOURCE_MANIFEST.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
files = [p for p in pkg.rglob("*") if p.is_file() and p.name not in {"SHA256SUMS.txt", "build_archive.py"}]
sums = [hashlib.sha256(p.read_bytes()).hexdigest() + "  " + p.relative_to(pkg).as_posix() for p in sorted(files)]
(pkg / "SHA256SUMS.txt").write_text("\n".join(sums) + "\n", encoding="utf-8")
zp = root / "Gemini_Collaboration_Archive_20261120.zip"
with zipfile.ZipFile(zp, "w", compression=zipfile.ZIP_DEFLATED) as z:
    for p in sorted(pkg.rglob("*")):
        if p.is_file() and p.name != "build_archive.py":
            z.write(p, Path("Gemini_Collaboration_Archive_20261120") / p.relative_to(pkg))
with zipfile.ZipFile(zp) as z:
    if z.testzip(): raise RuntimeError("ZIP integrity test failed")
print("ZIP", zp)
print("FILES", len(files), "BASELINE_LINES", len(baseline.read_text(encoding="utf-8").splitlines()))
print("BASELINE_SHA256", bh, "ZIP_BYTES", zp.stat().st_size, "ZIP_TEST PASS")
