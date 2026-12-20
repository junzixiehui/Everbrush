import * as Dialog from '@radix-ui/react-dialog';
import type { GoalDetail } from './types';
import { Icon } from '../../components/icons/Icon';

type Stage=NonNullable<GoalDetail['stageDraft']>;
type Props={stage:Stage;title:string;answers?:{answer:string}[];choices?:Record<string,string>};

export function StageDocument({stage,title,answers=[],choices={}}:Props) {
  const questions=stage.items.flatMap(w=>w.questions??[]);
  const remaining=questions.filter(q=>!choices[q.question]?.trim()).length;
  const work=stage.items.find(w=>w.documents.includes(title));
  return <Dialog.Root>
    <Dialog.Trigger className="stage-doc-link">预览《{title}》</Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Overlay className="goal-chat-shade"/>
      <Dialog.Content className="goal-chat stage-doc">
        <header><div>
          <Dialog.Title>{title}</Dialog.Title>
          <Dialog.Description>第 {stage.stage} 阶段 · 草稿预览，未生成正式文档</Dialog.Description>
        </div><Dialog.Close aria-label="关闭文档预览"><Icon name="close"/></Dialog.Close></header>
        <div className="goal-chat-log">
          {answers.length>0 && <details><summary>之前的回答（{answers.length} 项）</summary>
            <ul>{answers.map((a,i)=><li key={i}>{a.answer}</li>)}</ul></details>}
          {questions.length>0 && <><h3>还需要决定的事（{questions.length} 项）</h3>
            {questions.map((q,i)=><section key={i}>
              <strong>{i+1}. {q.question}</strong>
              <p><b>{choices[q.question]?.trim()?'试选':'建议'}</b>{choices[q.question]?.trim() || q.options[0]}</p>
            </section>)}</>}
          {work && <><h3>怎样检查内容是否完整</h3><p>{work.acceptance}</p></>}
        </div>
        <footer><strong>仅供预览，未生效</strong>　已试选 {questions.length-remaining} 项，未选 {remaining} 项</footer>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
