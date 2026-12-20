import type {CatalogCapability} from '../../../shared/toolbox';
export function UsageCounts({item}:{item:CatalogCapability}){
 const counts=new Map<string,number>();
 for(const {measure='执行',count} of item.usage){
   if(count!==null)counts.set(measure,(counts.get(measure)??0)+count);
 }
 return <>{[...counts].map(([measure,count])=><span key={measure}>{measure} <b>{count}</b> 次 </span>)}</>
}
