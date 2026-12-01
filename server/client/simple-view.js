// The Simple view bundle (scripts/build.mjs builds it into public/build/simple-view.js):
// @jylups/flowable-simple-view, which draws a BPMN process or a CMMN case plan
// as plain boxes. BPMN and CMMN pages load it beside their viewer; the page
// switches between the diagram and this view.

import { renderProcessOutline } from '@jylups/flowable-simple-view/bpmn';
import { renderCaseOutline } from '@jylups/flowable-simple-view/cmmn';

window.CmmnLensSimpleView = {
  process: renderProcessOutline,
  case: renderCaseOutline
};
