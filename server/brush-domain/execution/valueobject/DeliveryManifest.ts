type Manifest={evidence?:{artifactId:string}[];sourceEvidence?:{id:string;path:string;content:string;sha256:string}[]};

export function deliveryManifest(snapshotId:string|null|undefined,raw:unknown) {
  if (snapshotId==null) return {includes:()=>true,files:[]};
  const manifest:Manifest|null=raw ? JSON.parse(String(raw)) : null;
  const ids=new Set(manifest?.evidence?.map(link=>link.artifactId));
  return {includes:(id:unknown)=>typeof id==='string' && ids.has(id),files:manifest?.sourceEvidence??[]};
}
