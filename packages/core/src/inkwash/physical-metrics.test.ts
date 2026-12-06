import { describe, expect, it } from 'vitest';
import {
  classifyDraftCondition,
  computePhysicalProfile,
  detectCoarseRegister,
} from './physical-metrics.js';

describe('physical-metrics', () => {
  it('detects sensory-camera bloat, translationese jiang, and ping-pong dialogue on AI draft', () => {
    const aiDraft = [
      '夜色笼罩着旧街，冰凉的雨水顺着屋檐滑落，潮湿的空气里弥漫着一股铁锈味道，惨白的灯光扫过地面拉出阴影。',
      '他指尖微凉，喉结滚动了一下，将手里发凉的铁盒贴着胸口塞进了外套里，又将门栓轻轻扣上。',
      '她没有立刻回答，只是沉默了片刻，目光落在他脸上。',
      '“你真的确定要这么做？”',
      '“我没有别的选择。”',
      '“可这太冒险了。”',
      '“总得有人去试一试。”',
      '“好吧，那你小心。”',
    ].join('\n\n');

    const profile = computePhysicalProfile(aiDraft);
    expect(profile.sensoryCamera10k).toBeGreaterThan(80);
    expect(profile.jiangCount).toBeGreaterThanOrEqual(2);
    expect(profile.pingpongRuns10k).toBeGreaterThan(0);

    const diag = classifyDraftCondition(aiDraft, { segmentAiProb: 0.12, windowMaxAiProb: 0.2 });
    expect(diag.condition).toBe('heavy_ai_bloat');
    expect(diag.recommendedFidelityMode).toBe('reconstruct');
    expect(diag.recommendedWorkflow).toBe('surgical_director_then_engine');
    expect(diag.falseGreenRisk).toBe(true);
    expect(diag.signals.length).toBeGreaterThanOrEqual(2);
  });

  it('classifies restrained vs light registers and keeps clean human prose in preserve mode', () => {
    const restrained =
      '大堂里一众长老面色凝重，掌柜低头拨了拨算盘，道友既从旧街栈房来，便知宗门规矩不是摆设，凡事须按章程办事，切莫轻举妄动。';
    expect(detectCoarseRegister(restrained).register).toBe('restrained');

    const light =
      '叮咚一声，系统面板直接弹在眼前，这分期贷的利率简直离谱，好家伙，打工社畜连副本都不配进，还要先氪金签到。';
    expect(detectCoarseRegister(light).register).toBe('light');

    const humanLike = [
      '老周推开门的时候，灶上的水正好开了，壶嘴扑哧扑哧往外冒白汽，他顺手把火拧小，拎起桌角的搪瓷缸子倒了半杯凉白开灌下去。',
      '“人走了？”里屋传来媳妇懒洋洋的问话。',
      '“走了，说是明早再来算账。”老周把缸子往桌上一顿，扯过板凳坐下，摸出半截烟卷夹在耳朵上，心里盘算着明天得先去镇东头把那笔赊账要回来，免得家里周转不开，到时候连进货的本钱都凑不齐。',
    ].join('\n\n');

    const diag = classifyDraftCondition(humanLike, { segmentAiProb: 0.04, windowMaxAiProb: 0.08 });
    expect(diag.condition).toBe('clean_or_light');
    expect(diag.recommendedFidelityMode).toBe('preserve');
    expect(diag.falseGreenRisk).toBe(false);
  });
});
