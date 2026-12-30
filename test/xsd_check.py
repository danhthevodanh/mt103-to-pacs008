"""Validate converter output against the official ISO 20022 schema. Needs: pip install xmlschema"""
import json
import subprocess
import sys
from pathlib import Path

import xmlschema

ROOT = Path(__file__).resolve().parent.parent
JS = """
import { convert } from './src/convert.js';
import { samples } from './src/samples.js';
const [blocked, good, full] = Object.values(samples);
const cases = { blocked, good, full,
  'bank by name': good.replace(':59F:', ':57D://FW021000089\\nSOME BANK\\nSOME STREET\\n:59F:'),
  'own account': good.replace(':59F:', ':53B:/C/12345678\\n:59F:'),
  'party by BIC': good.replace(/:59F:[^:]*/, ':59A:/123\\nKKKKDEFF\\n'),
  'instruction code': good.replace(':32A:', ':23E:SDVA\\n:23E:CORT\\n:32A:'),
  'receiver charge': good.replace(':71A:SHA', ':71A:OUR\\n:71G:EUR5,00'),
};
const out = Object.fromEntries(Object.entries(cases).map(([k, v]) => [k, convert(v).xml]));
// A mandatory element is removed: this proves that the check can find errors.
out['MUST FAIL'] = out.good.replace(/<ChrgBr>.*/, '');
console.log(JSON.stringify(out));
"""

out = subprocess.run(["node", "--input-type=module", "-e", JS], cwd=ROOT, capture_output=True, check=True, encoding="utf-8").stdout
schema = xmlschema.XMLSchema(ROOT / "schema" / "pacs.008.001.08.xsd")
failed = False
for name, xml in json.loads(out).items():
    errors = [f"{e.path}: {e.reason}" for e in schema.iter_errors(xml)]
    ok = bool(errors) == (name == "MUST FAIL")
    failed |= not ok
    print("ok  " if ok else "FAIL", name, "" if ok else errors)
sys.exit(failed)
