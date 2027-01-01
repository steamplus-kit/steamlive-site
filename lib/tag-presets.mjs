// 自动生成：node scripts/build-tag-presets.mjs（标签名来自 Steam GetLocalizedNameForTags 官方接口）
// 精选玩法标签组设计参考 steamfolio categorizer.rs 的主题维度；标签 ID 为 Steam 官方数字 TagID。
'use strict';

export const SEED_TAGS = [[9,"策略","Strategy"],[19,"动作","Action"],[21,"冒险","Adventure"],[113,"免费开玩","Free to Play"],[122,"角色扮演","RPG"],[128,"大型多人在线","Massively Multiplayer"],[492,"独立","Indie"],[493,"抢先体验","Early Access"],[597,"休闲","Casual"],[599,"模拟","Simulation"],[699,"竞速","Racing"],[701,"体育","Sports"],[1616,"火车","Trains"],[1621,"音乐","Music"],[1625,"平台游戏","Platformer"],[1628,"类银河战士恶魔城","Metroidvania"],[1637,"狗","Dogs"],[1644,"驾驶","Driving"],[1645,"塔防","Tower Defense"],[1646,"砍杀","Hack and Slash"],[1647,"西部","Western"],[1651,"讽刺","Satire"],[1654,"放松","Relaxing"],[1659,"僵尸","Zombies"],[1662,"生存","Survival"],[1663,"第一人称射击","FPS"],[1664,"解谜","Puzzle"],[1665,"三消","Match 3"],[1666,"卡牌游戏","Card Game"],[1667,"恐怖","Horror"],[1669,"可模组化","Moddable"],[1670,"4X","4X"],[1671,"超级英雄","Superhero"],[1676,"即时战略","RTS"],[1677,"回合制","Turn-Based"],[1678,"战争","War"],[1684,"奇幻","Fantasy"],[1685,"合作","Co-op"],[1687,"潜行","Stealth"],[1693,"经典","Classic"],[1695,"开放世界","Open World"],[1697,"第三人称","Third Person"],[1698,"指向点击","Point & Click"],[1702,"制作","Crafting"],[1708,"战术","Tactical"],[1710,"超现实","Surreal"],[1714,"迷幻","Psychedelic"],[1716,"类 Rogue","Roguelike"],[1717,"六角格棋盘","Hex Grid"],[1719,"喜剧","Comedy"],[1720,"迷宫探索","Dungeon Crawler"],[1721,"心理恐怖","Psychological Horror"],[1730,"推箱子","Sokoban"],[1738,"隐藏物体","Hidden Object"],[1741,"回合战略","Turn-Based Strategy"],[1742,"剧情丰富","Story Rich"],[1743,"格斗","Fighting"],[1746,"篮球","Basketball"],[1752,"节奏","Rhythm"],[1753,"滑板","Skateboarding"],[1755,"太空","Space"],[1756,"好评原声音轨","Great Soundtrack"],[1770,"棋盘游戏","Board Game"],[1773,"街机","Arcade"],[1775,"玩家对战","PvP"],[1777,"蒸汽朋克","Steampunk"],[3798,"横向滚屏","Side Scroller"],[3799,"视觉小说","Visual Novel"],[3810,"沙盒","Sandbox"],[3814,"第三人称射击","Third-Person Shooter"],[3835,"后末日","Post-apocalyptic"],[3839,"第一人称","First-Person"],[3841,"本地合作","Local Co-Op"],[3843,"在线合作","Online Co-Op"],[3854,"故事架构丰富 ","Lore-Rich"],[3859,"多人","Multiplayer"],[3871,"2D","2D"],[3877,"精确平台","Precision Platformer"],[3878,"竞技","Competitive"],[3916,"老式","Old School"],[3920,"烹饪","Cooking"],[3942,"科幻","Sci-fi"],[3959,"轻度 Rogue","Roguelite"],[3964,"像素图形","Pixel Graphics"],[3965,"史诗级","Epic"],[3968,"物理","Physics"],[3978,"生存恐怖","Survival Horror"],[3987,"历史","Historical"],[4004,"复古","Retro"],[4026,"低容错","Difficult"],[4036,"跑酷","Parkour"],[4046,"龙","Dragons"],[4057,"魔法","Magic"],[4064,"惊悚","Thriller"],[4085,"动漫","Anime"],[4094,"极简主义","Minimalist"],[4115,"赛博朋克","Cyberpunk"],[4136,"欢乐","Funny"],[4145,"电影式","Cinematic"],[4150,"二战","World War II"],[4158,"清版动作","Beat 'em up"],[4166,"氛围","Atmospheric"],[4168,"军事","Military"],[4172,"中世纪","Medieval"],[4182,"单人","Singleplayer"],[4184,"棋类","Chess"],[4191,"3D","3D"],[4202,"贸易","Trading"],[4231,"动作角色扮演","Action RPG"],[4255,"清版射击","Shoot 'Em Up"],[4305,"彩色","Colorful"],[4325,"回合制战斗","Turn-Based Combat"],[4328,"城市营造","City Builder"],[4345,"鲜血","Gore"],[4364,"大战略","Grand Strategy"],[4434,"日系角色扮演","JRPG"],[4474,"电脑角色扮演","CRPG"],[4486,"自选历险体验","Choose Your Own Adventure"],[4508,"合作战役","Co-op Campaign"],[4520,"农场管理","Farming"],[4604,"黑暗奇幻","Dark Fantasy"],[4608,"剑术","Swordplay"],[4667,"暴力","Violent"],[4684,"战争游戏","Wargame"],[4695,"经济","Economy"],[4726,"可爱","Cute"],[4747,"角色自定义","Character Customization"],[4758,"双摇杆射击","Twin Stick Shooter"],[4791,"俯视","Top-Down"],[4821,"机甲","Mechs"],[4845,"资本主义","Capitalism"],[4885,"弹幕射击","Bullet Hell"],[5055,"电竞","eSports"],[5179,"冷战","Cold War"],[5186,"心理","Psychological"],[5363,"破坏","Destruction"],[5379,"2D 平台","2D Platformer"],[5608,"情感","Emotional"],[5613,"推理","Detective"],[5711,"团队导向","Team-Based"],[5716,"悬疑","Mystery"],[5752,"机器人","Robots"],[5851,"等角视角","Isometric"],[5923,"黑色幽默","Dark Humor"],[6041,"马匹","Horses"],[6052,"黑色","Noir"],[6129,"逻辑","Logic"],[6214,"鸟","Birds"],[6426,"选择取向","Choices Matter"],[6621,"弹球","Pinball"],[6625,"时空操控","Time Manipulation"],[6650,"裸露","Nudity"],[6915,"武术","Martial Arts"],[6971,"多结局","Multiple Endings"],[7038,"高尔夫","Golf"],[7332,"基地建设","Base Building"],[7368,"本地多人","Local Multiplayer"],[7432,"洛夫克拉夫特式","Lovecraftian"],[7481,"控制器","Controller"],[7556,"骰子","Dice"],[8122,"关卡编辑","Level Editor"],[8369,"调查","Investigation"],[8666,"奔跑","Runner"],[8945,"资源管理","Resource Management"],[9551,"恋爱模拟","Dating Sim"],[9564,"狩猎","Hunting"],[9626,"动物","Animals"],[10235,"生活模拟","Life Sim"],[10383,"交通运输","Transportation"],[10397,"网络梗","Memes"],[10437,"益智问答","Trivia"],[10695,"团队角色扮演","Party-Based RPG"],[10816,"分屏","Split Screen"],[11014,"互动小说","Interactive Fiction"],[11095,"Boss Rush","Boss Rush"],[12095,"色情内容","Sexual Content"],[12472,"管理","Management"],[12686,"吸血鬼","Vampires"],[13577,"航海","Sailing"],[14139,"回合制战术","Turn-Based Tactics"],[15045,"飞行","Flight"],[15277,"哲理","Philosophical"],[15564,"钓鱼","Fishing"],[16094,"神话","Mythology"],[16250,"赌博","Gambling"],[16598,"太空模拟","Space Sim"],[17015,"狼人","Werewolves"],[17389,"桌上游戏","Tabletop"],[17894,"猫","Cats"],[19780,"潜水艇","Submarine"],[21725,"战术角色扮演","Tactical RPG"],[21978,"虚拟现实","VR"],[25085,"触控","Touch-Friendly"],[26921,"政治模拟","Political Sim"],[28444,"单板滑雪","Snowboarding"],[29482,"类魂系列","Souls-like"],[31275,"基于文字","Text-Based"],[32322,"牌组构建","Deckbuilding"],[42804,"动作类 Rogue","Action Roguelike"],[87918,"农场模拟","Farming Sim"],[96359,"滑行","Skating"],[220585,"殖民模拟","Colony Sim"],[255534,"自动化","Automation"],[353880,"刷宝射击游戏","Looter Shooter"],[723991,"逆弹幕射击","Bullet Heaven"],[791774,"卡牌战斗","Card Battler"],[1091588,"牌组构建式类 Rogue","Roguelike Deckbuilder"],[1100689,"开放世界生存制作","Open World Survival Craft"],[1254546,"足球","Football (Soccer)"]];

export const TAG_GROUPS = [
  {
    "key": "souls",
    "label": "魂类高难",
    "desc": "魂系与高难动作挑战",
    "tagIds": [
      29482
    ]
  },
  {
    "key": "roguelike",
    "label": "肉鸽",
    "desc": "肉鸽、动作肉鸽与牌组肉鸽",
    "tagIds": [
      1716,
      3959,
      42804,
      1091588
    ]
  },
  {
    "key": "metroidvania",
    "label": "银河恶魔城",
    "desc": "银河城与类银河探索",
    "tagIds": [
      1628
    ]
  },
  {
    "key": "openworld",
    "label": "开放世界",
    "desc": "开放世界自由探索",
    "tagIds": [
      1695
    ]
  },
  {
    "key": "survival",
    "label": "生存沙盒",
    "desc": "生存、建造与沙盒玩法",
    "tagIds": [
      1662,
      3810,
      1100689
    ]
  },
  {
    "key": "jrpg",
    "label": "JRPG",
    "desc": "日式角色扮演",
    "tagIds": [
      4434
    ]
  },
  {
    "key": "crpg",
    "label": "CRPG",
    "desc": "美式硬核角色扮演",
    "tagIds": [
      4474
    ]
  },
  {
    "key": "arpg",
    "label": "动作RPG",
    "desc": "动作角色扮演与刷宝射击",
    "tagIds": [
      4231,
      353880
    ]
  },
  {
    "key": "fps",
    "label": "FPS",
    "desc": "第一人称射击",
    "tagIds": [
      1663
    ]
  },
  {
    "key": "tps",
    "label": "TPS / 第三人称射击",
    "desc": "第三人称射击与弹幕",
    "tagIds": [
      3814,
      4885
    ]
  },
  {
    "key": "tactics",
    "label": "战棋回合",
    "desc": "回合制策略、战棋与回合战斗",
    "tagIds": [
      1741,
      21725,
      14139
    ]
  },
  {
    "key": "strategy",
    "label": "策略",
    "desc": "策略与即时战略",
    "tagIds": [
      9
    ]
  },
  {
    "key": "sim",
    "label": "模拟经营",
    "desc": "模拟、经营与城市建设",
    "tagIds": [
      4328,
      220585,
      12472,
      255534
    ]
  },
  {
    "key": "deckcard",
    "label": "卡牌构筑",
    "desc": "卡牌构筑、卡牌对战与桌游",
    "tagIds": [
      32322,
      791774,
      1666
    ]
  },
  {
    "key": "puzzle",
    "label": "解谜推理",
    "desc": "解谜、侦探、悬疑与调查",
    "tagIds": [
      1664,
      5613,
      5716,
      8369
    ]
  },
  {
    "key": "platformer",
    "label": "平台跳跃",
    "desc": "横版与 3D 平台跳跃",
    "tagIds": [
      1625,
      5379,
      3877
    ]
  },
  {
    "key": "horror",
    "label": "恐怖惊悚",
    "desc": "恐怖、生存恐怖与心理恐怖",
    "tagIds": [
      1667,
      3978,
      1721
    ]
  },
  {
    "key": "visualnovel",
    "label": "视觉小说",
    "desc": "视觉小说与互动剧情",
    "tagIds": [
      3799,
      11014
    ]
  },
  {
    "key": "coop",
    "label": "合作联机",
    "desc": "线上、本地合作与多人联机",
    "tagIds": [
      1685,
      3843,
      3841
    ]
  },
  {
    "key": "story",
    "label": "剧情丰富",
    "desc": "剧情驱动叙事佳作",
    "tagIds": [
      1742
    ]
  }
];

export const GROUP_BY_KEY = new Map(TAG_GROUPS.map((g) => [g.key, g]));
export const SEED_TAG_MAP = new Map(SEED_TAGS.map(([id, name, en]) => [id, { id, name, en }]));
