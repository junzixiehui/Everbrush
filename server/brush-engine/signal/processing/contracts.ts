import {destinations} from '../../../brush-domain/workitem/entity/SignalMatters.js';
import {issueKinds} from '../../../brush-domain/workitem/entity/Issue.js';
import { assertSignal, record, text } from '../ingress/validation.js';

export const assessmentSchema = { type: 'object', additionalProperties: false, required: ['outcome','title','reason','question','completionCriteria','existingWorkId','issueKind'], properties: {
  issueKind:{type:'string',enum:['',...issueKinds]},
  outcome: { type: 'string', enum: ['create','clarify','ignore','link'] }, title: { type: 'string' }, reason: { type: 'string' },
  question: { type: 'string' }, completionCriteria: { type: 'array', items: { type: 'string' } }, existingWorkId: { type: 'string' },
} };
export const routingSchema = {type:'object',additionalProperties:false,required:['items'],properties:{
  items:{type:'array',items:{...assessmentSchema,
    required:[...assessmentSchema.required,'route','quote','projectId'],
    properties:{...assessmentSchema.properties,route:{type:'string',enum:destinations},quote:{type:'string'},projectId:{type:'string'}}
  }}
}};

export function validateAssessment(value: unknown) {
  const input = record(value);
  assertSignal(['create','clarify','ignore','link'].includes(String(input.outcome)), 'INVALID_ASSESSMENT', '研判没有给出合法去向。');
  const reason = text(input.reason, '研判依据', 4000);
  const title = typeof input.title === 'string' ? input.title.trim().slice(0, 160) : '';
  const criteria = Array.isArray(input.completionCriteria) ? input.completionCriteria.map(item => text(item, '完成标准', 1000)) : [];
  assertSignal(criteria.length <= 12, 'INVALID_ASSESSMENT', '完成标准最多12项。');
  assertSignal(input.outcome !== 'create' || title && criteria.length, 'INVALID_CANDIDATE', '形成工作需要明确标题和完成标准。');
  const question = input.outcome === 'clarify' ? text(input.question, '需要补充的问题', 2000) : '';
  const existingWorkId = input.outcome === 'link' ? text(input.existingWorkId, '关联工作') : '';
  const issueKind=issueKinds.find(kind=>kind===input.issueKind);
  assertSignal(input.issueKind===undefined || input.issueKind==='' || !!issueKind,'INVALID_ASSESSMENT','问题类别无效。');
  return { ...(issueKind?{issueKind}:{}),outcome: String(input.outcome), title, reason, question, completionCriteria: criteria, existingWorkId };
}
