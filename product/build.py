import argparse
import json
import os
from pathlib import Path
import re
import sys
import tempfile

import apple
import strong


ROOT = Path(__file__).resolve().parent.parent
PRODUCT = ROOT / 'product'


def main():
    parser = argparse.ArgumentParser(description='Build the private offline history report.')
    parser.add_argument('--apple', type=Path, default=ROOT / 'private/apple_health_export/export.xml')
    parser.add_argument('--strong', type=Path, default=ROOT / 'private/strong_workouts.csv')
    args = parser.parse_args()
    try:
        private = ROOT / 'private'
        destination = private / 'product'
        if private.is_symlink() or destination.is_symlink():
            raise ValueError('The private output directory must not be a symbolic link.')
        output = destination / 'index.html'
        if output.is_symlink() or any(output.resolve() == path.resolve() for path in (args.apple, args.strong)):
            raise ValueError('The output must be separate from the input files.')
        data = {'apple': apple.read_apple(args.apple), 'strong': strong.read_strong(args.strong)}
        encoded = json.dumps(data, ensure_ascii=True, allow_nan=False).replace('<', '\\u003c').replace('>', '\\u003e').replace('&', '\\u0026')
        replacements = {
            '@@DATA@@': encoded,
            '@@CSS@@': (PRODUCT / 'dashboard.css').read_text(encoding='utf-8'),
            '@@JS@@': (PRODUCT / 'metrics.js').read_text(encoding='utf-8') + '\n' + (PRODUCT / 'dashboard.js').read_text(encoding='utf-8'),
        }
        template = (PRODUCT / 'dashboard.html').read_text(encoding='utf-8')
        if any(template.count(marker) != 1 for marker in replacements):
            raise ValueError('The dashboard template is incomplete.')
        rendered = re.sub(r'@@(?:DATA|CSS|JS)@@', lambda match: replacements[match.group()], template)
        destination.mkdir(parents=True, exist_ok=True, mode=0o700)
        temporary = None
        try:
            with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=destination, delete=False) as handle:
                temporary = Path(handle.name)
                os.fchmod(handle.fileno(), 0o600)
                handle.write(rendered)
            os.replace(temporary, output)
        finally:
            if temporary is not None and temporary.exists():
                temporary.unlink()
    except (OSError, ValueError, UnicodeError):
        print('Could not build the report. Check the input files and private output directory.', file=sys.stderr)
        return 1
    print('Private report generated.')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
