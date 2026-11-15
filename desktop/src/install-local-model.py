"""Fetch the pinned local models into the designated private runtime folders."""

import hashlib
import json
import os
from pathlib import Path
import ssl
import subprocess
import sys
from urllib.request import urlopen
import venv


def install_step(label, command):
    print(f"BUTLERMESH_INSTALL_STAGE {label}", file=sys.stderr, flush=True)
    try:
        subprocess.run(command, check=True)
    except subprocess.CalledProcessError:
        raise SystemExit(1)


def download(spec, root):
    target = root / spec["path"]
    target.parent.mkdir(parents=True, exist_ok=True)

    def valid(file):
        if not file.is_file() or file.stat().st_size != spec["size"]:
            return False
        digest = hashlib.sha256()
        with file.open("rb") as stream:
            for block in iter(lambda: stream.read(1024 * 1024), b""):
                digest.update(block)
        return digest.hexdigest() == spec["sha256"]

    if valid(target):
        return
    partial = target.with_suffix(target.suffix + ".part")
    try:
        if os.name == "nt":
            # Windows curl uses the system TLS trust configuration, including the local proxy CA.
            curl = Path(os.environ["SystemRoot"]) / "System32/curl.exe"
            subprocess.run([str(curl), "--fail", "--silent", "--show-error", "--location", "--retry", "2",
                            "--proto", "=https", "--proto-redir", "=https", "--connect-timeout", "20",
                            "--max-time", "3600", "--max-filesize", str(spec["size"]),
                            "--output", str(partial), spec["url"]], check=True)
        else:
            with urlopen(spec["url"], timeout=45) as response, partial.open("wb") as output:
                downloaded = 0
                for block in iter(lambda: response.read(1024 * 1024), b""):
                    downloaded += len(block)
                    if downloaded > spec["size"]:
                        raise ValueError("Model exceeds its published size")
                    output.write(block)
        if not valid(partial):
            raise ValueError("Model integrity verification failed: " + target.name)
        partial.replace(target)
    finally:
        partial.unlink(missing_ok=True)


def install_cuda(spec, runtime):
    if os.name == "nt":
        certificates = set()
        for store in ("ROOT", "CA"):
            for data, encoding, trust in ssl.enum_certificates(store):
                if encoding == "x509_asn" and (trust is True or ssl.Purpose.SERVER_AUTH.oid in trust):
                    certificates.add(ssl.DER_cert_to_PEM_cert(data))
        if certificates:
            bundle = runtime / "windows-ca.pem"
            bundle.write_text("".join(sorted(certificates)), encoding="ascii")
            for key in ("SSL_CERT_FILE", "REQUESTS_CA_BUNDLE", "PIP_CERT", "CURL_CA_BUNDLE"):
                os.environ.setdefault(key, str(bundle))
    environment = runtime / "venv"
    python = environment / "Scripts/python.exe"
    if not python.is_file():
        venv.EnvBuilder(with_pip=True).create(environment)
    pip = [str(python), "-m", "pip", "install", "--disable-pip-version-check", "--progress-bar", "off",
           "--index-url", "https://pypi.org/simple", "--timeout", "60"]
    install_step("更新 Python 安装器", pip + ["pip==25.3"])
    install_step("安装 CUDA 运行时", pip + ["torch==2.8.0+cu128", "torchaudio==2.8.0+cu128",
                                          "--extra-index-url", "https://download.pytorch.org/whl/cu128"])
    dependency = (
        "moss-transcribe-diarize @ https://github.com/OpenMOSS/MOSS-Transcribe-Diarize/archive/79c675f0670cc2f824bcbcdd98263704f40f1f7e.zip"
        if spec["engine"] == "moss" else "faster-qwen3-tts==0.3.0"
    )
    install_step("安装模型依赖", pip + [dependency, "huggingface_hub", "soundfile"])
    install_step("下载模型权重", [str(python), "-c",
                    "import sys, torch; from huggingface_hub import snapshot_download; "
                    "assert torch.cuda.is_available() and torch.cuda.is_bf16_supported(), 'CUDA BF16 unavailable'; "
                    "snapshot_download(sys.argv[1], revision=sys.argv[2], local_dir=sys.argv[3], "
                    "ignore_patterns=['*.md', 'examples/*', '*.wav'])",
                    spec["repo"], spec["revision"], str(runtime / "weights")])
    ready = runtime / "installed.json"
    partial = ready.with_suffix(".part")
    partial.write_text(json.dumps({"revision": spec["revision"]}), encoding="utf-8")
    partial.replace(ready)


def main():
    catalog, model_id, builtin_root, runtime_parent = sys.argv[1:]
    spec = next(row for row in json.loads(Path(catalog).read_text(encoding="utf-8")) if row["id"] == model_id)
    if spec["requirements"]["desktop"] is None:
        raise ValueError("Model is unavailable on desktop")
    runtime = Path(runtime_parent).resolve() / model_id
    runtime.mkdir(parents=True, exist_ok=True)
    # Share downloaded wheels between models while keeping their package environments separate.
    os.environ.setdefault("PIP_CACHE_DIR", str(runtime.parent / "pip-cache"))
    os.environ.update(HF_HOME=str(runtime / "hf-cache"), TMP=str(runtime), TEMP=str(runtime),
                      HF_HUB_DISABLE_TELEMETRY="1")
    if "engine" in spec:
        install_cuda(spec, runtime)
    else:
        for file in spec["files"]:
            download(file, Path(builtin_root))


if __name__ == "__main__":
    main()
