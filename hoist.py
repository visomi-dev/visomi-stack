import json,sys
d=json.load(open(sys.argv[1])); names={}
def h(o):
    if isinstance(o,list): return [h(v) for v in o]
    if not isinstance(o,dict): return o
    p=o.get('properties')
    if isinstance(p,dict) and set(p)=={'product','domain','scope','generation'}:
        k=json.dumps(o,sort_keys=True); n=names.setdefault(k,'VaultKeyDomain'+(str(len(names)) if names else ''))
        d.setdefault('components',{}).setdefault('schemas',{})[n]=o
        return {'$ref':'#/components/schemas/'+n}
    return {k:h(v) for k,v in o.items()}
d['paths']=h(d['paths']); json.dump(d,open(sys.argv[2],'w'))
