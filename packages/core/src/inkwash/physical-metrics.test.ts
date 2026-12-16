import { describe, expect, it } from 'vitest';
import {
  classifyDraftCondition,
  computePhysicalProfile,
  detectCoarseRegister,
  scanDecorativeSlopWindows,
} from './physical-metrics.js';
import { detectAiOriginalRevert } from './paragraphs.js';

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
    expect(diag.slopAlertLevel).toBe('none');
  });

  it('escalates false-green decorative slop clusters (JFG-001) and secondary translationese (JFG-002)', () => {
    const jfg001 = [
      '只是在这精致的售楼大堂里，方正闻到的却是一股廉价荧光绿漆与发霉混合的味道。他不动声色地走到沙盘跟前，双眸一阵刺痛，方正眼皮都没眨。',
      '一声如惊雷般的怒喝，扎着双马尾，腰间挂着熏黑小丹炉的矮个女修庞小满一把揪住柜台内售楼小厮的衣领，一脚把中间的沙盘给踹倒在地。',
      '一个身穿洗得发白的破烂布衫，身材高瘦的男修右手倒拖着一根三尺来长的精铁撬棍，站在大门处，拦住了两名售楼伙计的去路。',
    ].join('\n\n');
    const slop1 = scanDecorativeSlopWindows(jfg001);
    expect(slop1.level).toBe('critical');
    const diag1 = classifyDraftCondition(jfg001, { segmentAiProb: 0.0009, windowMaxAiProb: 0.0458 });
    expect(diag1.falseGreenRisk).toBe(true);

    const jfg002 = [
      '她如今穿了一双耐脏的粗布千层底，每走一步都用侧耳倾听的方式确认周围是否有人。',
      '她舒了口气，从袖中掏出一个接驳传音符，刚要调动灵力催动，让雾外的黑船靠岸。',
      '金春花被吓得脸色煞白，下意识保护住包袱，方正缓缓逼近，“不过你走之前，还是先看一眼我从赵无德棉袄夹层里搜出来的东西比较好。”',
    ].join('\n\n');
    const slop2 = scanDecorativeSlopWindows(jfg002);
    expect(slop2.level).toBe('critical');
    const diag2 = classifyDraftCondition(jfg002, { segmentAiProb: 0.0011, windowMaxAiProb: 0.1168 });
    expect(diag2.falseGreenRisk).toBe(true);
  });

  it('catches word-level L3 decorative phrase reverts (JFG-001 regression)', () => {
    const orig =
      '只是在这精致的大堂里，方正闻到的是一股廉价荧光绿漆与发霉混合的味道。\n\n几行半透明的猩红小字浮现，方正眼皮都没眨。';
    const washed =
      '只是在大堂里，方正闻到一股劣质油漆与霉味。\n\n几行半透明的淡色小字浮现，方正没有抬头。';
    const reverted =
      '只是在大堂里，方正闻到一股廉价荧光绿漆与发霉混合的味道。\n\n几行半透明的猩红小字浮现，方正眼皮都没眨。';
    const check = detectAiOriginalRevert({
      currentContent: washed,
      nextContent: reverted,
      preEngineContent: orig,
      touchedParagraphs: [1, 2],
    });
    expect(check.decorativeReverts?.length).toBe(2);
    expect(check.decorativeReverts?.[0]?.phrases).toContain('廉价荧光绿漆与发霉混合的味道');
    expect(check.decorativeReverts?.[1]?.phrases).toEqual(
      expect.arrayContaining(['猩红小字', '眼皮都没眨']),
    );
  });
});
