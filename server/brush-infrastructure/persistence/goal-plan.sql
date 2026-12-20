CREATE TABLE cfg_goal_plan_template (
 id TEXT NOT NULL, version INTEGER NOT NULL CHECK(version>0),
 plan_json TEXT NOT NULL CHECK(json_valid(plan_json)),
 PRIMARY KEY(id,version)
) STRICT;
CREATE TABLE biz_goal_assignment (
 id TEXT PRIMARY KEY, goal_id TEXT NOT NULL REFERENCES biz_goal(id),
 employee_id TEXT NOT NULL REFERENCES cfg_digital_employee(id),
 started_at INTEGER NOT NULL, ended_at INTEGER, reason TEXT NOT NULL,
 UNIQUE(goal_id,id)
) STRICT;
CREATE UNIQUE INDEX goal_current_owner ON biz_goal_assignment(goal_id) WHERE ended_at IS NULL;
CREATE TABLE biz_goal_plan (
 id TEXT PRIMARY KEY, goal_id TEXT NOT NULL REFERENCES biz_goal(id), goal_version INTEGER NOT NULL,
 version INTEGER NOT NULL CHECK(version>0), project_id TEXT NOT NULL REFERENCES biz_project(id),
 assignment_id TEXT NOT NULL, policy_id TEXT NOT NULL REFERENCES biz_goal_context(id),
 template_id TEXT, template_version INTEGER,
 plan_json TEXT NOT NULL CHECK(json_valid(plan_json)), rule_json TEXT NOT NULL CHECK(json_valid(rule_json)),
 status TEXT NOT NULL CHECK(status IN ('active','superseded','closed')),
 progress TEXT NOT NULL, reason TEXT NOT NULL, created_at INTEGER NOT NULL,
 UNIQUE(goal_id,version), UNIQUE(goal_id,id),
 CHECK((template_id IS NULL)=(template_version IS NULL)),
 FOREIGN KEY(goal_id,assignment_id) REFERENCES biz_goal_assignment(goal_id,id),
 FOREIGN KEY(template_id,template_version) REFERENCES cfg_goal_plan_template(id,version)
) STRICT;
CREATE UNIQUE INDEX goal_current_plan ON biz_goal_plan(goal_id) WHERE status='active';
CREATE TABLE biz_goal_plan_stage (
 plan_id TEXT NOT NULL REFERENCES biz_goal_plan(id), stage_key TEXT NOT NULL,
 definition_json TEXT NOT NULL CHECK(json_valid(definition_json)),
 status TEXT NOT NULL CHECK(status IN ('pending','active','completed','review')),
 PRIMARY KEY(plan_id,stage_key)
) STRICT;
CREATE TABLE biz_goal_occurrence (
 goal_id TEXT NOT NULL REFERENCES biz_goal(id), goal_version INTEGER NOT NULL,
 rule_key TEXT NOT NULL, period_key TEXT NOT NULL, starts_at INTEGER NOT NULL, ends_at INTEGER NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('due','open','met','unknown','missed','exempt')),
 completed_at INTEGER, CHECK(ends_at>starts_at), CHECK(status!='met' OR completed_at IS NOT NULL),
 PRIMARY KEY(goal_id,rule_key,period_key)
) STRICT;
CREATE TABLE biz_goal_dispatch (
 goal_id TEXT NOT NULL, plan_id TEXT NOT NULL, intent_key TEXT NOT NULL,
 rule_key TEXT NOT NULL, period_key TEXT NOT NULL, stage_key TEXT,
 work_id TEXT NOT NULL REFERENCES biz_work_item(id), contract_json TEXT NOT NULL CHECK(json_valid(contract_json)),
 PRIMARY KEY(goal_id,rule_key,period_key,intent_key),
 FOREIGN KEY(goal_id,plan_id) REFERENCES biz_goal_plan(goal_id,id),
 FOREIGN KEY(plan_id,stage_key) REFERENCES biz_goal_plan_stage(plan_id,stage_key)
) STRICT;
CREATE INDEX goal_dispatch_work ON biz_goal_dispatch(work_id);
