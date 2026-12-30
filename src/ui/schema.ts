import { RELIEFS } from '../forest/relief';
import { BUSH_KINDS, type ForestSettings } from '../forest/types';
import { WEATHER } from '../render/climate';
import { PALETTES } from '../render/palettes';
import type { SceneSettings } from '../render/stage';
import type { TreeParams } from '../tree/params';
import type { Field, Group } from './controls';

const r = (path: string, label: string, min: number, max: number, step: number, hint?: string): Field => ({ kind: 'range', path, label, min, max, step, hint });
const c = (path: string, label: string): Field => ({ kind: 'color', path, label });
const s = (path: string, label: string, options: [string, string][]): Field => ({ kind: 'select', path, label, options });
const when = (f: Field, test: (t: TreeParams) => boolean): Field => ({ ...f, when: (root) => test(root as TreeParams) });

const crown = (t: TreeParams) => t.branches.levels > 0;
const twigs = (t: TreeParams) => t.branches.levels > 1;
const leafy = (t: TreeParams) => t.leaves.count > 0;
const vines = (t: TreeParams) => t.vines.hanging > 0 || t.vines.wrap > 0;

export const TREE_GROUPS: Group[] = [
  {
    title: 'Ствол', open: true, fields: [
      r('trunk.height', 'Высота, м', 2, 24, 0.1),
      r('trunk.radius', 'Толщина, м', 0.05, 2, 0.01),
      r('trunk.taper', 'Сужение', 0, 0.98, 0.01, 'Насколько ствол тоньше к вершине'),
      r('trunk.curve', 'Изгиб', 0, 1.5, 0.01),
      r('trunk.lean', 'Наклон, °', 0, 40, 1),
      r('trunk.flare', 'Расширение у корней', 0, 2.5, 0.01),
      r('trunk.bulge', 'Бочкообразность', 0, 1, 0.01),
      r('trunk.forks', 'Развилки', 0, 4, 1),
      when(r('trunk.forkHeight', 'Высота развилки', 0.05, 0.85, 0.01), (t) => t.trunk.forks > 0),
      when(r('trunk.forkAngle', 'Угол развилки, °', 5, 60, 1), (t) => t.trunk.forks > 0),
    ],
  },
  {
    title: 'Кора', fields: [
      s('bark.type', 'Рисунок', [['ridged', 'Трещины'], ['plates', 'Чешуйки'], ['birch', 'Берёста'], ['rings', 'Кольца'], ['smooth', 'Гладкая']]),
      c('bark.color', 'Цвет'),
      r('bark.relief', 'Рельеф', 0, 2, 0.05),
      r('bark.scale', 'Масштаб рисунка', 0.4, 2.5, 0.05),
      r('bark.moss', 'Мох', 0, 1, 0.01),
      when(c('bark.mossColor', 'Цвет мха'), (t) => t.bark.moss > 0),
    ],
  },
  {
    title: 'Корни', fields: [
      r('roots.count', 'Количество', 0, 16, 1),
      r('roots.length', 'Длина, м', 0.2, 8, 0.1),
      r('roots.radius', 'Толщина', 0.05, 0.9, 0.01, 'Доля от толщины ствола'),
      r('roots.rise', 'Подъём над землёй', 0, 3, 0.05),
      r('roots.curve', 'Извилистость', 0, 1.5, 0.01),
      r('roots.forks', 'Разветвления', 0, 4, 1),
      r('roots.stilt', 'Ходульные корни', 0, 1, 0.01, 'Поднимает корни по стволу, как у мангров'),
    ],
  },
  {
    title: 'Ветки', fields: [
      r('branches.levels', 'Уровни ветвления', 0, 4, 1),
      ...[
        s('branches.shape', 'Форма кроны', [['sphere', 'Шар'], ['dome', 'Купол'], ['cone', 'Конус'], ['flame', 'Пламя'], ['umbrella', 'Зонт'], ['cylinder', 'Колонна'], ['inverse', 'Воронка']]),
        r('branches.count', 'Главных веток', 1, 120, 1),
        r('branches.whorl', 'Веток в ярусе', 1, 9, 1, 'Больше одной: ветки растут кольцами, как у ели'),
        r('branches.start', 'Начало кроны', 0, 0.97, 0.01),
        r('branches.length', 'Длина', 0.05, 1, 0.01, 'Доля от высоты дерева'),
        r('branches.thickness', 'Толщина', 0.05, 1, 0.01),
        r('branches.angle', 'Угол, °', 10, 130, 1),
        r('branches.angleVar', 'Разброс угла, °', 0, 45, 1),
        r('branches.curve', 'Изгиб', 0, 1.5, 0.01),
        r('branches.lift', 'Тяга вверх или вниз', -1, 1, 0.01, 'Меньше нуля: ветки свисают, как у ивы'),
      ].map((f) => when(f, crown)),
      ...[
        r('branches.subCount', 'Побегов на ветке', 1, 16, 1),
        r('branches.subLength', 'Длина побегов', 0.1, 1.2, 0.01),
        r('branches.subAngle', 'Угол побегов, °', 5, 100, 1),
        r('branches.flat', 'Плоская раскладка', 0, 1, 0.01, 'Побеги в одной плоскости, как хвойная лапа'),
      ].map((f) => when(f, twigs)),
    ],
  },
  {
    title: 'Листья', fields: [
      r('leaves.count', 'Количество', 0, 24000, 100),
      ...[
        s('leaves.type', 'Вид', [['oak', 'Дуб'], ['maple', 'Клён'], ['oval', 'Овальный'], ['round', 'Берёза'], ['willow', 'Ива'], ['needle', 'Хвоя'], ['palm', 'Пальма'], ['blossom', 'Цветение']]),
        r('leaves.size', 'Размер, м', 0.05, 1.5, 0.01),
        r('leaves.sizeVar', 'Разброс размера', 0, 0.9, 0.01),
        c('leaves.colorA', 'Цвет, основной'),
        c('leaves.colorB', 'Цвет, второй'),
        r('leaves.droop', 'Свисание', 0, 1, 0.01),
        r('leaves.spread', 'Растопыренность', 0, 1, 0.01),
        r('leaves.fluff', 'Пышность света', 0, 1, 0.01, 'Освещать крону как объём, а не каждый лист отдельно'),
        r('leaves.glow', 'Просвечивание', 0, 1.5, 0.01),
      ].map((f) => when(f, leafy)),
    ],
  },
  {
    title: 'Листва по сезонам', fields: [
      r('leaves.fall', 'Опадание', 0, 1, 0.01, 'Ноль: вечнозелёное дерево. Единица: зимой стоит голым'),
      ...[
        c('leaves.autumnA', 'Осень, первый цвет'),
        c('leaves.autumnB', 'Осень, второй цвет'),
        r('leaves.bloom', 'Весеннее цветение', 0, 1, 0.01),
        c('leaves.bloomColor', 'Цвет цветов'),
      ].map((f) => when(f, (t) => t.leaves.count > 0 && t.leaves.fall > 0)),
    ],
  },
  {
    title: 'Лианы и плющ', fields: [
      r('vines.hanging', 'Свисающие лианы', 0, 90, 1),
      when(r('vines.hangLength', 'Длина лиан, м', 0.5, 14, 0.1), (t) => t.vines.hanging > 0),
      r('vines.wrap', 'Плющ на стволе', 0, 10, 1),
      when(r('vines.wrapTurns', 'Витки плюща', 0, 7, 0.1), (t) => t.vines.wrap > 0),
      when(r('vines.wrapHeight', 'Высота плюща', 0.05, 0.95, 0.01), (t) => t.vines.wrap > 0),
      ...[
        r('vines.thickness', 'Толщина, м', 0.01, 0.15, 0.005),
        r('vines.leaves', 'Густота листьев', 0, 2, 0.01),
        r('vines.leafSize', 'Размер листа, м', 0.05, 0.7, 0.01),
        c('vines.color', 'Цвет'),
      ].map((f) => when(f, vines)),
    ],
  },
  {
    title: 'Плоды и цветы', fields: [
      s('fruits.type', 'Вид', [['none', 'Нет'], ['fruit', 'Плоды'], ['cone', 'Шишки'], ['flower', 'Цветы']]),
      ...[
        r('fruits.count', 'Количество', 0, 500, 5),
        r('fruits.size', 'Размер, м', 0.04, 0.7, 0.01),
        c('fruits.color', 'Цвет'),
      ].map((f) => when(f, (t) => t.fruits.type !== 'none')),
    ],
  },
  {
    title: 'Гибкость на ветру', fields: [
      r('flex.trunk', 'Ствол', 0, 1.5, 0.01),
      r('flex.branches', 'Ветки', 0, 1.5, 0.01),
      r('flex.leaves', 'Листья', 0, 1.5, 0.01),
    ],
  },
];

const land = (f: Field, test: (t: ForestSettings['terrain']) => boolean): Field => ({ ...f, when: (root) => test((root as ForestSettings).terrain) });

export const FOREST_GROUPS: Group[] = [
  {
    title: 'Рельеф', open: true, fields: [
      s('terrain.kind', 'Форма', RELIEFS),
      r('terrain.size', 'Размер участка, м', 60, 320, 5),
      r('terrain.relief', 'Высота рельефа, м', 0, 40, 0.5),
      land(r('terrain.scale', 'Ширина форм', 0.3, 3, 0.05), (t) => t.kind !== 'map'),
      land(r('terrain.rough', 'Неровность', 0, 1, 0.01), (t) => t.kind !== 'map'),
      land(r('terrain.ridge', 'Гребни и уступы', 0, 1, 0.01, 'У холмов заостряет гребни, у каньона и столовых гор делает стенки ступенчатыми'), (t) => ['hills', 'canyon', 'mesa'].includes(t.kind)),
      r('terrain.arid', 'Пески', 0, 1, 0.01, 'Доля песка вместо травы'),
    ],
  },
  {
    title: 'Вода', open: true, fields: [
      r('terrain.water', 'Уровень воды', 0, 1, 0.01, 'Ноль выключает воду'),
      ...[
        r('water.clarity', 'Прозрачность', 0, 1, 0.01, 'Насколько глубоко видно дно'),
        r('water.reflect', 'Отражения', 0, 1.5, 0.01),
        r('water.caustics', 'Блики на дне', 0, 2, 0.01, 'Сетка солнечного света на мелководье. В тени, в пасмурную погоду и ночью её нет'),
        r('water.waves', 'Рябь', 0, 2.5, 0.01),
        r('water.surf', 'Прибой и пена', 0, 2, 0.01, 'Волны накатывают на берег там, где воды много: у островов и больших озёр. На прудах прибоя нет'),
        c('colors.water', 'Цвет глубины'),
      ].map((f) => land(f, (t) => t.water > 0.01)),
    ],
  },
  {
    title: 'Горы вдали', open: true, fields: [
      r('terrain.peaks', 'Высота гор, м', 0, 600, 5),
      land(r('terrain.distance', 'Расстояние, м', 250, 1500, 10), (t) => t.peaks > 0),
      r('terrain.snow', 'Снег на вершинах', 0, 1, 0.01),
      r('plant.far', 'Лес вдали', 0, 1, 0.01, 'Упрощённые деревья за пределами участка, до самых гор. Ноль убирает их'),
    ],
  },
  {
    title: 'Фактура земли', fields: [
      r('terrain.bump', 'Рельеф текстур', 0, 2, 0.01, 'Сила нормалей у травы, почвы, камня, песка и снега'),
      r('terrain.texture', 'Крупность', 0.4, 3, 0.05),
      r('terrain.strata', 'Слои в скалах', 0, 1, 0.01),
    ],
  },
  {
    title: 'Посадка деревьев', open: true, fields: [
      r('plant.count', 'Деревьев', 0, 1500, 10),
      r('plant.spacing', 'Расстояние, м', 1, 14, 0.1),
      r('plant.clump', 'Поляны', 0, 1, 0.01, 'Ноль: ровный лес, единица: рощи и открытые поляны'),
      r('plant.grouping', 'Породы группами', 0, 1, 0.01),
      r('plant.sizeVar', 'Разброс размера', 0, 0.8, 0.01),
      r('plant.slope', 'Предельный уклон, °', 5, 60, 1),
    ],
  },
  {
    title: 'Кусты, цветы и травы', open: true, fields: [
      s('flora.bushKind', 'Вид кустов', BUSH_KINDS),
      r('flora.bushes', 'Кусты', 0, 1, 0.01),
      r('flora.flowers', 'Цветы', 0, 1, 0.01),
      c('flora.flowerA', 'Цвет цветов, первый'), c('flora.flowerB', 'Цвет цветов, второй'),
      r('flora.ferns', 'Папоротники', 0, 1, 0.01, 'Растут в тени деревьев'),
      r('flora.tallGrass', 'Высокие злаки', 0, 1, 0.01),
      r('flora.mushrooms', 'Грибы', 0, 1, 0.01),
      r('flora.reeds', 'Камыш', 0, 1, 0.01, 'Растёт у воды'),
      r('flora.lilies', 'Кувшинки', 0, 1, 0.01, 'Растут на мелководье'),
      r('flora.cacti', 'Кактусы', 0, 1, 0.01, 'Растут на песке и голой почве'),
      r('ground.grass', 'Густота травы', 0, 1, 0.01),
      r('ground.grassHeight', 'Высота травы, м', 0.1, 1.2, 0.01),
      r('ground.rocks', 'Камни', 0, 600, 5),
    ],
  },
  {
    title: 'Живность', open: true, fields: [
      r('life.animals', 'Звери и утки', 0, 1, 0.01, 'Олени, косули и зайцы на земле, утки на воде. Близко к себе не подпускают'),
      r('life.birds', 'Птицы', 0, 1, 0.01),
      r('life.insects', 'Бабочки и светлячки', 0, 1, 0.01, 'Бабочки летают днём у цветов, светлячки ночью'),
      r('life.clouds', 'Тени облаков', 0, 1, 0.01),
    ],
  },
  {
    title: 'Цвета земли', fields: [
      c('colors.grassA', 'Трава, тёмная'), c('colors.grassB', 'Трава, светлая'), c('colors.soil', 'Почва'),
      c('colors.rock', 'Скалы'), c('colors.sand', 'Песок'),
    ],
  },
];

/** Пейзаж вокруг дерева в редакторе: те же ползунки, но без размера участка и своей карты высот. */
export const SCENERY_GROUPS: Group[] = FOREST_GROUPS.map((g) => ({
  ...g,
  open: ['Горы вдали', 'Кусты, цветы и травы'].includes(g.title),
  title: g.title === 'Посадка деревьев' ? 'Лес вокруг' : g.title,
  fields: g.fields.filter((f) => f.path !== 'terrain.size').map((f) => (f.kind === 'select' ? { ...f, options: f.options.filter(([id]) => id !== 'map') } : f)),
}));

const wind = (strength: number, speed: number, gusts: number, turbulence: number) => ({
  'wind.strength': strength, 'wind.speed': speed, 'wind.gusts': gusts, 'wind.turbulence': turbulence,
});

export const sceneGroups = (skies: [string, string][]): Group[] => [
  {
    title: 'Время года', open: true,
    chips: [['Весна', { 'season.month': 4.4 }], ['Лето', { 'season.month': 6.5 }], ['Осень', { 'season.month': 9.6 }], ['Зима', { 'season.month': 0.5 }]],
    fields: [
      r('season.month', 'Месяц', 0, 12, 0.05, '0 это начало января, 12 конец декабря. Листва желтеет и опадает постепенно'),
      r('season.leafFall', 'Падающие листья', 0, 3, 0.05, 'Осенью листья падают сами, летом изредка'),
    ],
  },
  {
    title: 'Погода', open: true, fields: [
      s('weather.type', 'Сейчас', WEATHER),
      { ...r('weather.power', 'Сила', 0.1, 1.5, 0.01, 'Дождь, гроза и метель усиливают и ветер'), when: (root) => !['clear', 'cloudy'].includes((root as SceneSettings).weather.type) },
    ],
  },
  {
    title: 'Ветер',
    chips: [['Штиль', wind(0.05, 0.7, 0.2, 0.3)], ['Бриз', wind(0.45, 1, 0.5, 0.5)], ['Ветер', wind(1, 1.25, 0.6, 0.7)], ['Буря', wind(2.1, 1.6, 0.8, 1)]],
    fields: [
      r('wind.strength', 'Сила', 0, 3, 0.01),
      r('wind.direction', 'Направление, °', 0, 360, 1),
      r('wind.speed', 'Скорость', 0, 3, 0.01),
      r('wind.gusts', 'Порывы', 0, 1, 0.01),
      r('wind.turbulence', 'Турбулентность', 0, 1.5, 0.01),
    ],
  },
  {
    title: 'Свет (HDRI)', fields: [
      s('light.sky', 'Небо', skies),
      r('light.rotation', 'Поворот неба, °', 0, 360, 1),
      r('light.exposure', 'Экспозиция', 0.2, 3, 0.01),
      r('light.sun', 'Яркость солнца', 0, 3, 0.01),
      r('light.ambient', 'Рассеянный свет', 0, 3, 0.01),
      r('light.shadow', 'Плотность теней', 0, 1, 0.01),
      r('light.fog', 'Дымка', 0, 1.5, 0.01),
    ],
  },
  {
    title: 'Лучи и блики', open: true, fields: [
      r('glow.rays', 'Лучи сквозь кроны', 0, 2, 0.01, 'Видны, когда камера смотрит в сторону солнца или луны'),
      r('glow.flare', 'Ореол и блики', 0, 2, 0.01),
      { ...r('glow.stars', 'Звёзды', 0, 2, 0.01, 'Мерцают на ясном ночном небе, иногда падают'), when: (root) => (root as SceneSettings).light.sky === 'night' },
    ],
  },
  {
    title: 'Дальность прорисовки', open: true,
    chips: [['Быстро', { 'detail.distance': 0.6 }], ['Обычно', { 'detail.distance': 1 }], ['Далеко', { 'detail.distance': 2 }], ['Максимум', { 'detail.distance': 4 }]],
    fields: [
      r('detail.distance', 'Подробность вдали', 0.5, 4, 0.1, 'Насколько далеко от камеры деревья, трава и цветы остаются подробными. Чем больше, тем выше нагрузка на видеокарту'),
    ],
  },
  {
    title: 'Пиксели', fields: [
      r('pixel.size', 'Размер пикселя', 1, 12, 1),
      s('pixel.palette', 'Палитра', PALETTES.map((p) => [p.id, p.label])),
      { ...r('pixel.levels', 'Ступени яркости', 0, 48, 1, 'Ноль выключает ступени'), when: (root) => (root as SceneSettings).pixel.palette === 'none' },
      r('pixel.dither', 'Дизеринг', 0, 1, 0.01),
      r('pixel.outline', 'Контуры', 0, 1, 0.01),
      r('pixel.smooth', 'Сглаживание внутри пикселя', 1, 3, 1, 'Больше: чище картинка, но выше нагрузка на видеокарту'),
      r('pixel.saturation', 'Насыщенность', 0, 2, 0.01),
      r('pixel.contrast', 'Контраст', 0.5, 1.8, 0.01),
    ],
  },
];
