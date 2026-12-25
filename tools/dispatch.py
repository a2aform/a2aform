"""Generate briefs or create isolated worktrees. Does not contact an AI or push changes."""
from pathlib import Path
import argparse, csv, json, subprocess
ROOT = Path(__file__).resolve().parents[1]
lanes = json.loads((ROOT/'plan/lanes.json').read_text(encoding='utf-8'))
with (ROOT/'qa/acceptance.csv').open(encoding='utf-8-sig') as f:
    tests={row[0]:row for row in list(csv.reader(f))[1:]}
th_tests={}
if (ROOT/'qa/th-acceptance.csv').exists():
    with (ROOT/'qa/th-acceptance.csv').open(encoding='utf-8-sig') as f:
        th_tests={row[0]:row for row in list(csv.reader(f))[1:]}
ex_tests={}
if (ROOT/'qa/ex-acceptance.csv').exists():
    with (ROOT/'qa/ex-acceptance.csv').open(encoding='utf-8-sig') as f:
        ex_tests={row[0]:row for row in list(csv.reader(f))[1:]}
def verify():
    owners={}
    assert len({i['id'] for i in lanes})==len(lanes)==9
    assert set(lanes[-1]['tests'])==set(tests)
    if th_tests:
        assert set(lanes[-1].get('thTests',[]))==set(th_tests)
    if ex_tests:
        assert set(lanes[-1].get('exTests',[]))==set(ex_tests)
    for item in lanes:
        assert set(item['tests']) <= set(tests)
        assert set(item.get('thTests',[])) <= set(th_tests)
        assert set(item.get('exTests',[])) <= set(ex_tests)
        for path in item['write']:
            assert path and not path.startswith('/') and '..' not in path
            assert not any(path.startswith(a) or a.startswith(path) for a in owners), path
            owners[path]=item['id']
def git(*args):
    return subprocess.check_output(['git','-C',str(ROOT),*args], text=True).strip()
def brief(x):
    print('#',x['id'],x['name'])
    print('你负责 a2aform/a2aform 的',x['branch'],'分支。先读 AGENTS.md、GROK.md、docs/skills/a2aform-catalog/SKILL.md 和 docs/engineering/g00-a-handoff.md。')
    print('写入范围为',', '.join(x['write']))
    print(x['goal'], x['first'], x['done'],sep='\n')
    print('依赖未合并时按 contracts 和 fixtures 写测试替身。依赖变更报给 G00，不覆盖其他组的代码。')
    print('本组要提供的 AF 回归证据如下。')
    for k in x['tests']:
        row=tests[k]
        print('-',k,row[1],row[2])
    if x.get('thTests'):
        print('本组要提供的 TH 模板与演练证据如下。')
        for k in x['thTests']:
            row=th_tests[k]
            print('-',k,row[1],row[3])
    if x.get('exTests'):
        print('本组要提供的 EX 全球目录与分发证据如下。')
        for k in x['exTests']:
            row=ex_tests[k]
            print('-',k,row[1],row[3])
    print('回复分支、提交、文件、通过与失败的命令、真实或模拟、未决风险和下游接线点。')
def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('command',choices=['list','brief','worktrees','check'])
    p.add_argument('bot',nargs='?',choices=[x['id'] for x in lanes])
    p.add_argument('--base',default='HEAD')
    p.add_argument('--out',type=Path,default=ROOT.parent/'a2aform-lanes')
    args=p.parse_args()
    verify()
    items=[x for x in lanes if not args.bot or x['id']==args.bot]
    if args.command=='check':
        print('9 public lanes, no conflicting write prefixes,',len(tests),'AF cases,',len(th_tests),'TH cases,',len(ex_tests),'EX cases')
        return
    if args.command=='worktrees':
        sha=git('rev-parse','--verify',args.base+'^{commit}')
        out=args.out.resolve()
        if out==ROOT or ROOT in out.parents:raise SystemExit('keep worktrees outside this checkout')
        for x in items:
            dest=out/x['id']
            if dest.exists() or git('branch','--list',x['branch']):
                raise SystemExit('branch or path already exists, inspect it first: '+str(dest))
        out.mkdir(parents=True,exist_ok=True)
        for x in items:
            print(git('worktree','add','-b',x['branch'],str(out/x['id']),sha))
        return
    for x in items:
        if args.command=='list':print(x['id'],x['name'],x['branch'])
        else:brief(x)
if __name__=='__main__':
    main()
