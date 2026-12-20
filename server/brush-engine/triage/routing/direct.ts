import {readSignal} from '../../../brush-infrastructure/outadaptor/repository/signal/repository';
import {receiveInput} from '../../../brush-infrastructure/outadaptor/repository/execution';
import type {EventSubscriber} from '../../../brush-infrastructure/events/subscriber';
import {emit} from '../../../brush-infrastructure/events/record.js';

// A direct instruction is scoped to one manual submission. Subscription delivery shares the same input key.
export const directAssessment:EventSubscriber={
  id:'direct-assessment@1',types:['signal.assessment_requested'],
  consume(db,event) {
    if (event.version!==1) return;
    const signal=readSignal(db,event.subject_id);
    const data=signal.content.data;
    if (signal.ingressRef.kind!=='manual' || signal.ingestionMode!=='live' ||
        !data || typeof data!=='object' || Array.isArray(data) || data.autoAssess!==true) return;
    const inputId=receiveInput(db,'module',signal.id,{text:signal.content.text,data,sourceId:signal.sourceId});
    emit(db,'signal.assessment_enqueued',signal.id,inputId,{sourceSequence:event.sequence});
  }
};
