# Copies the compiled bytecode + ABI the admin deploy wizard needs into the frontend.
# Run after `forge build`: python script/export-artifacts.py
import json, pathlib
NAMES = ["LockeyPoolGate", "UniswapV4Adapter", "FeeManager", "MigrationManager", "LaunchpadFactory", "NativeRouter"]
out = {}
for n in NAMES:
    j = json.loads(pathlib.Path(f"out/{n}.sol/{n}.json").read_text())
    code = j["bytecode"]["object"]
    assert code.startswith("0x") and "__$" not in code, f"{n}: unlinked bytecode"
    out[n] = {"abi": j["abi"], "bytecode": code}
dest = pathlib.Path("../frontend/src/data/ely-artifacts.json")
dest.write_text(json.dumps(out))
print("wrote", dest, {k: len(v["bytecode"]) // 2 for k, v in out.items()})
