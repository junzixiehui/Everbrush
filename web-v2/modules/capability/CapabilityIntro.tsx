import { guideLabels, type CapabilityGuide } from '../../../shared/capability-guides';

export function CapabilityIntro({ profile, heading = '职责与交付', showInput = false }: {
  profile: CapabilityGuide; heading?: string; showInput?: boolean;
}) {
  const input = <dl>{(['input', 'constraints'] as const).map(key => <div key={key}><dt>{guideLabels[key]}</dt><dd>{profile[key]}</dd></div>)}</dl>;
  return <section className="studio-panel capability-intro"><h3>{heading}</h3>
    <p className="copy">{profile.purpose}</p>
    <dl><div><dt>能交付什么</dt><dd>{profile.output}</dd></div><div><dt>怎么做</dt><dd>{profile.method}</dd></div></dl>
    {showInput ? <section><h4>输入要求与约束</h4>{input}</section> : <details><summary>输入要求与约束</summary>{input}</details>}
  </section>;
}
