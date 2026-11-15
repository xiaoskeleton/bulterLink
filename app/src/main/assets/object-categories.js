const objectCategoryRules = [
  {
    "name": "电子产品",
    "pattern": "手机|平板|笔记本|电脑|显示器|电视|遥控器|充电|电源线|数据线|耳机|音响|键盘|鼠标|路由器|摄像|相机|投影|游戏机|智能手表|读卡器|插线板|插座"
  },
  {
    "name": "厨房餐饮",
    "pattern": "杯|碗|盘|碟|筷|汤匙|勺|叉|菜刀|锅|壶|砧板|餐具|饭盒|餐盒|保鲜|水瓶|开瓶器|咖啡|餐垫"
  },
  {
    "name": "食品饮料",
    "pattern": "水果|蔬菜|零食|面包|饮料|矿泉水|牛奶|鸡蛋|苹果|香蕉|橘子|橙子|饼干|茶叶"
  },
  {
    "name": "家具家居",
    "pattern": "桌|椅|沙发|茶几|床|枕|被子|床单|靠垫|柜|置物架|书架|灯|窗帘|地毯|镜子|相框|花盆|收纳|挂钩|垃圾桶|垫子"
  },
  {
    "name": "衣物配饰",
    "pattern": "衣|裤|裙|袜|鞋|拖鞋|帽|围巾|手套|皮带|腰带|眼镜|手表|首饰|项链|戒指|手链"
  },
  {
    "name": "清洁洗护",
    "pattern": "纸巾|毛巾|牙刷|牙膏|洗发|沐浴|肥皂|洗手液|清洁|抹布|扫把|拖把|吸尘|洗衣液|消毒|梳子|吹风机"
  },
  {
    "name": "文具书籍",
    "pattern": "书|本子|笔记本纸|铅笔|圆珠笔|钢笔|中性笔|签字笔|马克笔|文具|笔筒|橡皮|剪刀|胶带|胶水|便签|文件|杂志|纸张"
  },
  {
    "name": "出行随身",
    "pattern": "钥匙|钱包|卡包|证件|身份证|门禁卡|雨伞|行李|背包|书包|手提包|挎包|手提袋"
  },
  {
    "name": "工具耗材",
    "pattern": "螺丝|扳手|钳子|锤子|卷尺|工具|电池|手电筒|扎带|胶枪|胶带"
  },
  {
    "name": "玩具运动",
    "pattern": "玩具|积木|玩偶|球拍|篮球|足球|羽毛球|瑜伽|哑铃|健身|跑步机"
  },
  {
    "name": "宠物用品",
    "pattern": "猫|狗|宠物|牵引绳|逗猫|喂食器|猫砂|猫抓"
  },
  {
    "name": "其他",
    "pattern": ""
  }
];
function householdObjectCategory(name,rules=objectCategoryRules){
 let selected=rules.length-1,longest=0;
 for(const [index,rule] of rules.entries()){
  if(!rule.pattern)continue;
  for(const match of name.matchAll(new RegExp(rule.pattern,"gu"))){
   if(match[0].length>longest){longest=match[0].length;selected=index;}
  }
 }
 return selected;
}
