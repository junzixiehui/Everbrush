export const sessionExecutions = `(
  SELECT s.id AS session_id,s.project_id,s.problem_category,step.run_id,max(turn.resumed) AS session_resumed
  FROM run_session s
  JOIN run_runtime_binding b ON b.session_id=s.id AND b.binding_kind='session'
  JOIN run_conversation_turn turn ON turn.binding_id=b.id AND turn.channel='agent'
  JOIN run_attempt a ON a.invocation_id=turn.id AND a.channel='step'
  JOIN run_workflow_step step ON step.id=a.step_id
  WHERE s.channel='project'
  GROUP BY s.id,step.run_id
)`;
