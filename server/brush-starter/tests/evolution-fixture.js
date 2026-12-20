import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function evolutionWorkspace(root) {
  for (const id of ['self-evolution','product-evolution']) {
    const folder = join(root,'.everbrush','capabilities','employees',id);
    mkdirSync(folder,{recursive:true});
    writeFileSync(join(folder,'AGENT.md'),[
      '# '+id,'## 范围','核对页面改动及工作流结果。','## 输入','本次交付和验收记录。',
      '## 交付','改进建议和验证结果。','## 授权','仅检查隔离样本。','## 验收','回读原始证据。',
    ].join('\n'),{flag:'wx'});
  }
  const folder = join(root,'fixtures','product-evolution');
  mkdirSync(folder,{recursive:true});
  writeFileSync(join(folder,'SKILL.md'),'---\nname: product-evolution\ndescription: 核对示例交付结果\nversion: 1.0.0\n---\n检查证据并整理改进建议。\n',{flag:'wx'});
  return root;
}
