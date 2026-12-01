# Structure d'un rapport Looker Studio (getReport) → JSON : pages, graphiques (position, dimensions, métriques, filtres).
# Usage : python3 -I structure.py <dossier du rapport>   → écrit <dossier>/structure.json
import json,sys,re,html,os
d=sys.argv[1]; s=open(os.path.join(d,'getReport.json')).read(); rc=json.loads(s[s.index('{'):])['reportConfig']; rep=rc['report']
filters={f['key']:f['value'] for f in (rep['resource'].get('filter') or {}).get('entry',[])}
def leaf(e):
    src=(e.get('queryTimeTransformation',{}).get('dataTransformation',{}) or {})
    return {'include':e.get('include',True),'field':src.get('sourceFieldName') or e.get('concept',{}).get('name'),'formula':src.get('textFormula'),'op':e.get('filterConditionType'),'values':e.get('stringValues') or [str(x) for x in e.get('numberValues',[])]}
def expr(e):
    if 'filterExpression' in e and len(e)==1: return expr(e['filterExpression'])
    for j in ('and','or'):
        if j in e and isinstance(e[j],dict) and 'filterDefinitions' in e[j]: return {j:[expr(x) for x in e[j]['filterDefinitions']]}
    for k,j in (('andFilterExpression','and'),('orFilterExpression','or')):
        if k in e:
            v=e[k]; v=v if isinstance(v,list) else v.get('filterExpressions') or v.get('expressions') or [v]
            return {j:[expr(x) for x in v]}
    if 'filterExpression' in e: return expr(e['filterExpression'])
    if 'filterExpressions' in e: return {'and':[expr(x) for x in e['filterExpressions']]}
    return leaf(e)
def filt(fid):
    f=filters.get(fid)
    return {'id':fid,'name':f.get('name'),'expr':expr(f.get('filterDefinition',{}))} if f else {'id':fid,'name':None,'expr':None}
def concept(c):
    q=c.get('queryTimeTransformation',{}); dt=q.get('dataTransformation',{})
    return {'field':dt.get('sourceFieldName'),'name':q.get('displayTransformation',{}).get('displayName'),'formula':dt.get('textFormula'),'aggregation':dt.get('aggregation')}
def txt(prop):
    m=re.findall(r'"text": ?"((?:[^"\\]|\\.)*)"', json.dumps(prop,ensure_ascii=False))
    return ' | '.join(re.sub(r'\s+',' ',html.unescape(re.sub(r'<[^>]+>',' ',json.loads('"'+x+'"')))).strip() for x in m)
nav={}
def walk(o):
    if isinstance(o,dict):
        if 'pageId' in o and ('displayName' in o or 'name' in o): nav[o['pageId']]={'name':o.get('displayName') or o.get('name'),'hidden':bool(o.get('hiddenFromViewer'))}
        for v in o.values(): walk(v)
    elif isinstance(o,list):
        for v in o: walk(v)
walk(rc.get('navigationInfo'))
order=list(nav.keys())
def comp(c):
    pr=c.get('propertyConfig',{}).get('componentProperty',{}); at=c.get('attributeConfig',{}).get('componentAttribute',{})
    defs={x['name']:concept(x) for x in c.get('conceptDefs',[])}
    names=lambda k:[defs.get(n,{'field':n}) for lc in (pr.get(k) or {}).get('labeledConcepts',[]) for n in lc['value'].get('conceptNames',[])]
    out={'type':c.get('type'),'top':at.get('top',0),'left':at.get('left',0),'width':at.get('width',0),'height':at.get('height',0),'datasource':c.get('datasourceId')}
    if c.get('type') in ('simple-description','simple-text'): out['text']=txt(pr)
    else:
        out['dimensions']=names('dimensions'); out['metrics']=names('metrics'); out['breakdown']=names('breakdownDimensions')
        out['filters']=[filt(f) for f in pr.get('filters',[]) if isinstance(f,str)]
        out['inheritFilters']=pr.get('inheritFilters',True); out['ownDateRange']='dateDuration' in pr and bool(pr.get('dateDuration'))
        out['dateDuration']=pr.get('dateDuration'); out['rows']=pr.get('row')
        t=(pr.get('chartTitleProperty') or {}); out['title']=t.get('chartTitleText') if t.get('chartTitleShowTitle') else None
    return out
pages=[]
for p in rc['page']:
    pg=p['page']; pa=pg.get('attributeConfig',{}).get('pageAttribute',{}); pp=pg.get('propertyConfig',{}).get('pageProperty',{})
    n=nav.get(p['pageId'],{'name':pa.get('name'),'hidden':False})
    comps=[comp(c) for c in pg.get('componentConfig',[]) if c.get('type') not in ('generic-shape','image-component','arrow','rectangle','line','circle','shape')]
    pages.append({'id':p['pageId'],'name':n['name'],'hidden':n['hidden'],'order':order.index(p['pageId']) if p['pageId'] in order else 99,'datasource':pg.get('datasourceId'),
                  'filters':[filt(f) for f in pp.get('filters',[]) if isinstance(f,str)],'components':sorted(comps,key=lambda c:(round(c['top']/40),c['left']))})
pages.sort(key=lambda p:p['order'])
json.dump({'name':rc['shareable']['name'],'pages':pages},open(os.path.join(d,'structure.json'),'w'),ensure_ascii=False,indent=1)
print(rc['shareable']['name'],len(pages),'pages',sum(len(p['components']) for p in pages),'éléments')
