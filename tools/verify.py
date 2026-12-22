"""Local, read-only check of the specification package. Python 3.12."""
from collections import Counter
import json
from pathlib import Path
import re
import subprocess
import sys
from urllib.parse import unquote

ROOT = Path(__file__).resolve().parents[1]

def run(*args):
    subprocess.run([sys.executable, '-B', *args], cwd=ROOT, check=True)

def unique_object(pairs):
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise ValueError('duplicate JSON key')
    return obj

def dictionaries():
    keys = None
    states = set('DRAFT AWAITING_CONFIRMATION SUBMITTED NEEDS_INFO ACCEPTED WITHDRAWN'.split())
    for tag in ['en','zh-CN','ja','es']:
        obj = json.loads((ROOT/'fixtures'/'locales'/(tag+'.json')).read_text(encoding='utf-8'),
                         object_pairs_hook=unique_object)
        assert all(isinstance(x,str) and x.strip() for x in obj.values()), tag
        assert all('status.'+s in obj for s in states)
        names = {k: Counter(re.findall(r'\{[a-zA-Z_]\w*\}',v)) for k,v in obj.items()}
        if keys is None:
            keys = names
        assert len(names) >= 100 and keys == names, 'missing string or placeholder in '+tag
    print(f'4 dictionaries, {len(keys)} keys each, all parameters and statuses match.')

def links():
    count=0
    for folder in ['.', 'docs', 'contracts']:
        for src in (ROOT/folder).glob('*.md' if folder=='.' else '**/*.md'):
            for href in re.findall(r'\]\(([^)\s]+)\)',src.read_text(encoding='utf-8')):
                if href.startswith(('#','https://','http://','mailto:')):
                    continue
                path = (src.parent / unquote(href.split('#')[0])).resolve()
                assert path.is_relative_to(ROOT) and path.exists(), (src, href)
                count+=1
    print(f'{count} internal links resolved.')

if __name__ == '__main__':
    if not __debug__:
        sys.exit('Do not disable Python assertions.')
    dictionaries()
    links()
    run('tools/dispatch.py','check')
    run('qa/check_contract.py')
    run('-m','unittest','discover','-s','reference','-v')
    run('reference/replay.py')
    run('tools/check-d1.py')
    print('Specification checks passed. Product and deployment acceptance remain separate.')
