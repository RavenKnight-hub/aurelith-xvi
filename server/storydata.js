'use strict';
// The Sundered Oath: an original year-long weekly story saga for Aurelith XVI: Echoes of the Astral Tide.
// 53 chapters (a prologue and 52 weekly chapters). The last chapter unlocks
// 365 days after the story begins. Every chapter has four story steps.

const { AREA_NAMES } = require('./mountdata');

const TOTAL = 53;
const RELEASE_MS = Math.round((365 * 24 * 60 * 60 * 1000) / 52);

const ARCS = [
  {
    id: 1, name: "The Fallen Star",
    chapters: [
      {
        title: "A Star Falls on Green Meadows",
        summary: "A burning star strikes the old shrine hill above Green Meadows. Mirelle Vayne, a wandering star-scholar, saves you from masked raiders and shows you the Dawnheart, a shard of living light that chooses you.",
        beats: [
          "A burning star tears across the dusk and strikes the old shrine hill.",
          "Masked Duskbound raiders ambush you, and Mirelle Vayne drives them back.",
          "Mirelle shows you the Dawnheart, a warm shard of living light.",
          "The Dawnheart pulses as star-mad beasts gather in the meadow."
        ],
      },
      {
        title: "The Duskbound Tithe",
        summary: "The Duskbound Choir takes villagers for a star tithe. Corin Draeg, captain of the meadow watch, joins you to break their camp and free the captives.",
        beats: [
          "Corin Draeg, captain of the watch, finds a list of missing villagers.",
          "The Duskbound camp sits in a ring of scorched grass and black banners.",
          "You break the camp and free the villagers before the tithe bell rings.",
          "Scouts report that the Choir is digging beneath the old shrine."
        ],
      },
      {
        title: "The Hollow Bell",
        summary: "Beneath the meadow shrine hangs a bell that rings without a hand. High Cantor Vesper speaks through it, and you claim the second Dawnshard before the bell cracks.",
        beats: [
          "A hollow bell tolls below the shrine although no one touches it.",
          "High Cantor Vesper speaks through the bell and calls you a thief of heaven.",
          "You silence the bell and take the second shard from its iron heart.",
          "Mirelle marks the first title of your journey: Star-Touched."
        ],
      },
      {
        title: "The Woods Remember",
        summary: "The Dawnheart leads you into Whispering Woods, where the trees have turned against travelers. A rogue named Sylas Varn cuts you free from a thorn trap.",
        beats: [
          "The Dawnheart pulls you north into Whispering Woods.",
          "Thorn traps close on the path until a rogue named Sylas Varn cuts you free.",
          "Sylas says the forest started whispering after a star shard fell nearby.",
          "The trees weep dark sap that burns like frost."
        ],
      },
      {
        title: "A Song in the Thorns",
        summary: "Sylas knows a hidden grove where the Duskbound hold a captured scout. You follow the shard's song through the thorns and learn what the Choir seeks.",
        beats: [
          "Sylas leads you toward a grove that sings in a voice like breaking glass.",
          "Duskbound guards march a captured scout toward a thorn gate.",
          "You ambush the guards and free the scout.",
          "The scout says the Choir wants the Skyfire Crown."
        ],
      },
      {
        title: "The Green Wound",
        summary: "The star's wound in the forest spreads toward the roots of the world. Mirelle uses the Dawnshard to seal it, and you both glimpse a cold star beyond the sky.",
        beats: [
          "A green wound in the earth breathes black mist across the roots.",
          "Mirelle kneels beside the wound and pours Dawnheart light into it.",
          "For one heartbeat you see a pale star devouring other stars.",
          "Mirelle whispers a name you do not know: Nihrym."
        ],
      },
      {
        title: "The Goblin Shaman's Star",
        summary: "Goblins in the deep caves hoard a third shard for their shaman. You face a star-eaten guardian in the dark and take the shard back to the surface.",
        beats: [
          "Goblin drums echo through the caves beneath the forest.",
          "Their shaman wears a star shard on a chain of iron teeth.",
          "A star-eaten beast rises from the cave floor when you take the shard.",
          "You defeat the beast and earn the title Starfall Witness."
        ],
      },
    ],
  },
  {
    id: 2, name: "The Iron Banner",
    chapters: [
      {
        title: "Banners at the Border",
        summary: "Legions of the Iron Dominion pour through the eastern caves under Legate Varkos. Corin brings word that Riverside Ruins has fallen.",
        beats: [
          "Iron Dominion legions march out of the eastern caves under Legate Varkos.",
          "Refugees flood the goblin tunnels with tales of burning farms.",
          "Corin Draeg rallies the watch and asks you to stand with him.",
          "You answer the call and head south toward Riverside Ruins."
        ],
      },
      {
        title: "The Broken Pass",
        summary: "The Dominion blocks the old pass with a war engine. Sylas finds a map of the legion's supply trains, and you cut the line before it can shell the ruins.",
        beats: [
          "A war engine chokes the pass with smoke and flying stone.",
          "Sylas lifts a supply map from a fallen engineer.",
          "You raid the supply train and burn its powder carts.",
          "The engine falls silent and the road to the ruins opens."
        ],
      },
      {
        title: "Ruins of the Old Concord",
        summary: "In Riverside Ruins you meet Ysolde Marr, a tide-priestess who guards an ancient treaty. She says the Dawnheart is a key, not a weapon.",
        beats: [
          "Ysolde Marr sings to the flooded stones of Riverside Ruins.",
          "She reads the Dawnheart and calls it the key to the Astral Gate.",
          "The old Concord once bound kings, tides, and stars in one oath.",
          "Varkos arrives too late. You escape with Ysolde through the vaults."
        ],
      },
      {
        title: "The Sunken Oath",
        summary: "Varkos seeks the Tideglass Key to open the way to the north. You race him through flooded halls and keep the inner door shut.",
        beats: [
          "The Tideglass Key glows inside a vault behind a wall of sea water.",
          "Dominion soldiers flood the halls in search of the same door.",
          "Ysolde holds the tide while you break the wheels of Varkos's siege cart.",
          "Varkos leaves a burning mark on the door and swears to return."
        ],
      },
      {
        title: "The Betrayal of Captain Hale",
        summary: "Corin's old friend Captain Hale sells the watch's route to Varkos. You break the trap, save the wounded, and show the Dominion that the Concord still stands.",
        beats: [
          "Captain Hale sells the watch's route over a cup of sour wine.",
          "Dominion riders fall on the camp at dawn.",
          "Corin is wounded defending the wounded, and Hale flees.",
          "You gather the survivors and swear to bring Hale to justice."
        ],
      },
      {
        title: "Ashes on the Wind",
        summary: "The army marches into the Ashen Wastes, where the Dominion has built a foundry. You see the cost of the war in every burned village.",
        beats: [
          "Ash falls like grey snow across the road to Ashen Wastes.",
          "Smoke from a Dominion foundry stains the whole horizon.",
          "Ysolde tends the sick while Corin counts the missing.",
          "You promise the people that the foundry will not burn another home."
        ],
      },
      {
        title: "The Iron Heart",
        summary: "You enter the foundry and find the Iron Heart, a machine fed by star shards. To stop it you must break its chains before Varkos escapes north with a prize shard.",
        beats: [
          "The Iron Heart beats inside the foundry like a second sun.",
          "Shackled workers feed star shards into its glowing mouth.",
          "You break the chains and free the workers.",
          "Varkos escapes through the north gate with a shard and the Skyfire key."
        ],
      },
      {
        title: "Ironbane",
        summary: "Varkos leaves a rearguard and a war golem to hold the wastes. You break the rearguard, claim the foundry for the Concord, and take the title Ironbane.",
        beats: [
          "A war golem blocks the road north, its armor painted with iron crowns.",
          "The rearguard fights hard, but Corin's company holds the line.",
          "You break the golem and raise the Concord banner over the foundry.",
          "The people name you Ironbane, and the hunt for Varkos begins."
        ],
      },
    ],
  },
  {
    id: 3, name: "The Frostbound Crown",
    chapters: [
      {
        title: "The Frozen Pass",
        summary: "Varkos flees into the Frozen Pass with the Dawnheart's twin. The cold bites deep, and Ysolde hears a bell under the ice.",
        beats: [
          "Snow closes over the road and the wind carries a distant bell.",
          "Ysolde hears a hymn under the ice and says a temple sleeps below.",
          "Varkos leaves frozen banners to mark his trail.",
          "You press on through the pass before the storm swallows the tracks."
        ],
      },
      {
        title: "The Hollow Choir",
        summary: "Duskbound singers wait in a ruined chapel, their voices opening cracks in the ice. You silence the choir and learn Vesper is close.",
        beats: [
          "Hooded singers chant in a chapel made of blue ice.",
          "Every verse splits the glacier and wakes what sleeps below.",
          "You break the singing circle and scatter the choir.",
          "A letter on the altar bears the seal of High Cantor Vesper."
        ],
      },
      {
        title: "The Skyfire Crown",
        summary: "Deep in a glacier vault you find the Skyfire Crown, a circlet of white flame. A frost guardian wakes to test whether you can carry it.",
        beats: [
          "A crown of white fire floats in the heart of the glacier.",
          "The ice cracks and a frost guardian takes shape before the vault.",
          "You fight through the guardian's storm and prove your resolve.",
          "The Skyfire Crown cools in your hands and points toward a thawed stair."
        ],
      },
      {
        title: "The Sunken Temple",
        summary: "The thawed stair leads down to the Sunken Temple, where Ysolde's people once kept the tides in balance. The Choir already holds the outer sanctum.",
        beats: [
          "The stair descends into a temple drowned beneath the ice.",
          "Ysolde lights the tide lamps and the drowned halls breathe again.",
          "Duskbound sentries guard the outer sanctum.",
          "You clear the sanctum and find the temple's inner door."
        ],
      },
      {
        title: "The Tideglass Key",
        summary: "Varkos steals the Tideglass Key and tries to wake the temple's tide. Ysolde stops the flood while you corner him on the causeway.",
        beats: [
          "Varkos presses the Tideglass Key into the inner door.",
          "Water rises in the halls as the temple wakes in anger.",
          "Ysolde sings the tide back while you cut off Varkos's escape.",
          "A shadow pours from Varkos's cloak and wounds him for his failure."
        ],
      },
      {
        title: "The Skyfire Trial",
        summary: "Wounded and abandoned by his emperor, Varkos faces you in the temple court. You win the trial and claim the Skyfire Crown's power.",
        beats: [
          "Varkos staggers into the court, his armor cracked and his eyes hollow.",
          "He says his emperor promised to unmake death itself.",
          "You defeat him and the shadow leaves his body with a scream.",
          "The Skyfire Crown burns bright. You earn the title Skyfire Bearer."
        ],
      },
    ],
  },
  {
    id: 4, name: "The Gilded Serpent",
    chapters: [
      {
        title: "Bandit Hold",
        summary: "The road leads to Bandit Hold, a free city of exiles ruled by Lady Sable, the Gilded Serpent. She holds the fourth Dawnshard as a trophy.",
        beats: [
          "Bandit Hold rises from the cliffs with banners of gold and green.",
          "Lady Sable, the Gilded Serpent, holds court in a hall of stolen coins.",
          "She shows you a Dawnshard set in her crown.",
          "Sable says a story is worth more than gold, and offers a bargain."
        ],
      },
      {
        title: "The Serpent's Bargain",
        summary: "Sable will trade the shard for a favor: silence a rival gang and recover a stolen ledger. Sylas knows the city's tunnels better than anyone.",
        beats: [
          "Sable asks you to recover her ledger from a rival gang.",
          "Sylas leads you through the old aqueducts under the city.",
          "You corner the gang in a gambling den and take the ledger back.",
          "Sable smiles and says the real test is yet to come."
        ],
      },
      {
        title: "A Thief's Honor",
        summary: "Sable's lieutenant sells her to the Duskbound and tries to hand over the shard. You break the ambush and show the exiles what honor means.",
        beats: [
          "Sable's lieutenant opens the gates to masked Duskbound killers.",
          "The city fights in every street and on every roof.",
          "Sylas faces his old mentor and disarms him without a kill.",
          "Sable gives you the shard and a serpentsworn escort."
        ],
      },
      {
        title: "Mossy Highlands",
        summary: "High above the clouds, the Mossy Highlands are dying of a strange grey frost. Clan elders say the frost began when a star fell in the south.",
        beats: [
          "Grey frost creeps over the highland fields in the middle of summer.",
          "Clan elders say the frost tastes of the same star that fell in the meadow.",
          "Ysolde mixes moss and tide water to ease the sick.",
          "The Dawnheart points to a ring of ancient standing stones."
        ],
      },
      {
        title: "The Stone Circles",
        summary: "The standing stones remember the Astral Wardens, the first keepers of the Dawnheart. Mirelle finally admits she was one of them.",
        beats: [
          "Standing stones hum as you carry the shards between them.",
          "Mirelle speaks the old words of the Astral Wardens.",
          "She confesses that she helped forge the Dawnheart long ago.",
          "The stones show a path down to the drowned lands."
        ],
      },
      {
        title: "The Hollow Hunt",
        summary: "Duskbound hunters chase Sylas for a map he stole before you met him. You spring their trap and learn the fifth shard lies in Blighted Marsh.",
        beats: [
          "Duskbound hunters carry chains meant for Sylas.",
          "Sylas admits the map in his coat is a Duskbound relic.",
          "You turn the ambush and trap the hunters in their own net.",
          "One hunter talks before the dark takes him. The next shard lies in Blighted Marsh."
        ],
      },
      {
        title: "Blighted Marsh",
        summary: "Blighted Marsh is dying, not from poison, but from a slow unmaking. Ysolde draws the corruption into tide stones while you fight the creatures it makes.",
        beats: [
          "Black vines strangle the marsh and choke the old water lanes.",
          "Ysolde draws the unmaking into her tide stones, one stone at a time.",
          "Creatures born from the rot rise from every pool.",
          "You see a dark star reflected in the water, watching."
        ],
      },
      {
        title: "The Drowned Choir",
        summary: "High Cantor Vesper waits in a drowned chapel with the fifth shard and a truth: Emperor Malachar made a pact with Nihrym to save his dying empire.",
        beats: [
          "Vesper sings from a chapel that sank a hundred years ago.",
          "She says Emperor Malachar sold the world to Nihrym to save his throne.",
          "The dead rise from the marsh to her music.",
          "Vesper escapes on a black barge with the shard and a smile."
        ],
      },
      {
        title: "Serpentbreaker",
        summary: "Vesper's champion rises from the deepest pool and tries to swallow the marsh. You break its coils, free the tide, and claim the title Serpentbreaker.",
        beats: [
          "A serpent made of black water rises from the deepest pool.",
          "Sable's corsairs and highland clans strike together.",
          "You break the serpent's coils and let the clean tide rush in.",
          "Vesper vanishes north. You take the title Serpentbreaker."
        ],
      },
    ],
  },
  {
    id: 5, name: "The Shadowed Oath",
    chapters: [
      {
        title: "Crystal Caverns",
        summary: "The sixth shard sings in Crystal Caverns, showing visions of a war before history. You move toward the voice and find the cave alive with memory.",
        beats: [
          "Crystal walls repeat your own footsteps a second late.",
          "Visions of ancient Astral Wardens march across the cave roof.",
          "A shard of the Dawnheart floats in a beam of quiet light.",
          "The vision shows a Warden turning his back on his oath."
        ],
      },
      {
        title: "The Mirror Shard",
        summary: "The crystals show every fear you carry. Sylas sees himself in iron armor, and Mirelle sees the day she sealed Nihrym away.",
        beats: [
          "The mirror shard shows Sylas wearing the iron crown of the Dominion.",
          "It shows Ysolde singing a final song and fading into the tide.",
          "Mirelle sees herself closing the Astral Gate and failing.",
          "You break the mirror's hold and promise to write a different ending."
        ],
      },
      {
        title: "The Deep Promise",
        summary: "Ancient carvings reveal that the Dawnheart was made to bind Nihrym, the Unmaking Star. One Warden broke his oath and became the Hollow Regent.",
        beats: [
          "Carvings deep in the cavern tell of Nihrym, the Unmaking Star.",
          "The Astral Wardens forged the Dawnheart to bind the star in sleep.",
          "One Warden betrayed his oath and opened his mind to Nihrym.",
          "The traitor became the Hollow Regent, the voice behind the dominion."
        ],
      },
      {
        title: "Dragon's Spine",
        summary: "The road climbs Dragon's Spine, where the dragon Vaelthir guards the old pass. Vaelthir tests your company before offering a weapon of old starlight.",
        beats: [
          "Vaelthir the dragon coils across Dragon's Spine like a ridge of living stone.",
          "She tests your strength with wind and flame, but does not kill.",
          "Sylas speaks to her without fear and she remembers his old vow.",
          "Vaelthir offers a shard of moonsilver from her hoard."
        ],
      },
      {
        title: "The Wyrm's Test",
        summary: "Vaelthir will give the moonsilver only to those who climb to her nest and face the truth of the Hollow Regent. You pass her trial and learn where he hides.",
        beats: [
          "The climb to Vaelthir's nest passes through wind and old bones.",
          "The dragon asks what you will sacrifice to save a world that fears you.",
          "You answer honestly, and she gives you the moonsilver.",
          "Vaelthir shows you Shadowed Keep, built atop a dead star."
        ],
      },
      {
        title: "The Broken Oath",
        summary: "Mirelle tells the full story of her failure: she and the Hollow Regent were friends before the first sealing. You help her carry the guilt and plan the strike.",
        beats: [
          "Mirelle admits the Hollow Regent was once her closest friend.",
          "She says she can still hear his voice under the iron crown.",
          "Sylas sharpens the moonsilver and promises to bring her home.",
          "You mark Shadowed Keep on the map and prepare the final assault."
        ],
      },
      {
        title: "Shadowed Keep",
        summary: "The company storms Shadowed Keep. Corin returns with the full Concord army while you open the inner gate from inside.",
        beats: [
          "Shadowed Keep rises from black rock with no windows and one gate.",
          "Corin's army strikes the walls while you climb through the old drain.",
          "Duskbound guards fall back from room to room.",
          "You open the inner gate and let the Concord pour in."
        ],
      },
      {
        title: "The Iron Regent",
        summary: "Emperor Malachar waits in his hall with a hollow crown and a voice that is not his own. The Hollow Regent reveals himself in fire and shadow.",
        beats: [
          "Emperor Malachar sits alone on a throne of black iron.",
          "His shadow stands up before him and speaks with many voices.",
          "The Hollow Regent steps out of the emperor's body.",
          "Malachar collapses, freed for one breath, and whispers: save Aurelith XVI: Echoes of the Astral Tide."
        ],
      },
      {
        title: "Shadowbane",
        summary: "The Hollow Regent takes the shape of a ruined star and tries to break the keep. You hold the line and end his first form, earning the title Shadowbane.",
        beats: [
          "The Hollow Regent swells into a shape like a dying star.",
          "Stone breaks and the sky over Shadowed Keep turns black.",
          "You strike with the Dawnheart and the moonsilver together.",
          "The first form of the Regent falls. You earn the title Shadowbane."
        ],
      },
    ],
  },
  {
    id: 6, name: "The Emberforge War",
    chapters: [
      {
        title: "Emberforge",
        summary: "With Shadowed Keep taken, the alliance turns to Emberforge. Master smith Brom Ironvale says the moonsilver can be reborn as a blade to cut the Void.",
        beats: [
          "Emberforge glows under the mountain with a thousand furnaces.",
          "Master Brom Ironvale says the moonsilver is too cold to bite Nihrym.",
          "He asks for dawnfire from the Skyfire Crown to warm the forge.",
          "You feed the crown's flame into the forge and the metal begins to sing."
        ],
      },
      {
        title: "The Last Alloy",
        summary: "Brom needs a living spark to bind the blade. Mirelle gives her own light to the forge, growing faint, and the Sunspark blade is born.",
        beats: [
          "The final alloy needs a living spark to hold the starlight.",
          "Mirelle steps to the anvil without hesitation.",
          "She pours her Dawnheart light into the metal and her hair turns white.",
          "The Sunspark blade rises from the forge, warm as morning."
        ],
      },
      {
        title: "The Forge Awakens",
        summary: "The forge's old guardian wakes to test the new blade. You temper Sunspark in battle and prepare the company to march on the Void Rift.",
        beats: [
          "The forge guardian wakes and blocks the way to the cooling vats.",
          "You test Sunspark against living iron and ancient fire.",
          "The blade holds. Brom names it the Dawnblade.",
          "Scouts report that the Void Rift is widening beyond Emberforge."
        ],
      },
      {
        title: "Void Rift",
        summary: "The company crosses into the Void Rift, where gravity breaks and lost worlds drift like broken ships. Corin holds the gate while you search for Malachar's trail.",
        beats: [
          "The Void Rift tears a wound in the mountains and swallows light.",
          "Corin plants his banner at the gate and swears no one will be left behind.",
          "The ground floats in shards and dead stars hang in the dark.",
          "You follow a trail of ash toward a ruined throne."
        ],
      },
      {
        title: "The Hollow King",
        summary: "Malachar waits beside the broken throne, half himself and half Nihrym's puppet. You fight the Hollow King and reach the man beneath.",
        beats: [
          "Malachar waits beside a throne that drifts in the dark.",
          "His body moves like a puppet while his eyes beg you to strike.",
          "You break the star chains around his heart.",
          "Malachar falls to his knees, free at last, and asks you to end it."
        ],
      },
      {
        title: "Voidwarden",
        summary: "Nihrym's shadow rises from the rift and sends a world-breaker to seal the breach. You destroy the world-breaker and hold the Rift open, earning the title Voidwarden.",
        beats: [
          "A world-breaker climbs out of the rift with a hundred arms.",
          "Malachar gives his last strength to hold the breach open.",
          "You cut the world-breaker apart with the Dawnblade.",
          "The rift steadies. You earn the title Voidwarden."
        ],
      },
    ],
  },
  {
    id: 7, name: "The Astral Gate",
    chapters: [
      {
        title: "Celestial Spire",
        summary: "The Dawnblade points to Celestial Spire, where the Astral Gate waits. A young astronomer named Talen Ash helps you read the stars.",
        beats: [
          "Celestial Spire climbs above the clouds into a river of stars.",
          "Talen Ash, an astronomer, shows you a gate hidden in the constellation.",
          "The Dawnheart shards wake one by one as you climb.",
          "The Astral Gate opens as a ring of blue fire."
        ],
      },
      {
        title: "The Gate of Dawn",
        summary: "The gate tests your memories and shows the first Dawn. Mirelle's spirit guides you through, and you restore the Dawnheart to its full light.",
        beats: [
          "The gate shows every choice that led you here.",
          "Mirelle's voice meets you in the light and says you are ready.",
          "The shards join into one Dawnheart, brighter than the sun.",
          "A road of starlight unfolds toward the prison of Nihrym."
        ],
      },
      {
        title: "Astral Guardian",
        summary: "A guardian older than the Wardens bars the starlight road. You duel it beneath the stars, prove your purpose, and earn the title Astral Guardian.",
        beats: [
          "A guardian of stone and starlight stands on the starlight road.",
          "It asks who gave you the right to judge a star.",
          "You answer with action, and the Dawnblade rings like a bell.",
          "The guardian bows and lets you pass. You earn the title Astral Guardian."
        ],
      },
    ],
  },
  {
    id: 8, name: "The Abyssal Heart",
    chapters: [
      {
        title: "Abyssal Depths",
        summary: "Beneath the world lies the Abyssal Depths, where Nihrym's prison hangs in a sea of night. Ysolde sings to keep the dark from drowning the company.",
        beats: [
          "The road sinks into the Abyssal Depths, where light falls like rain.",
          "Ysolde sings a tide hymn that keeps the dark at arm's length.",
          "Captive star guardians hang in chains of black fire.",
          "You break the first chain and the depths shudder."
        ],
      },
      {
        title: "The First Warden",
        summary: "The First Warden of the Astral order waits in the deepest cell, weakened but alive. He tells you Nihrym was once a star of creation and teaches you the final word.",
        beats: [
          "The First Warden waits in a cell carved from night.",
          "He says Nihrym was born to make new stars, then turned to unmaking.",
          "He teaches you the word that can wake the Dawnheart's true power.",
          "You free him, and he gives his remaining strength to your company."
        ],
      },
      {
        title: "Abyssal Light",
        summary: "The last chain breaks and the prison of Nihrym cracks open. A final guardian rises to stop you, but you defeat it and earn the title Abyssal Light.",
        beats: [
          "The last chain shatters and the prison of Nihrym begins to open.",
          "A guardian of living shadow rises to keep the star sealed.",
          "You defeat it with Sunspark and the voices of your friends.",
          "The way to Eternity's End is open. You earn the title Abyssal Light."
        ],
      },
    ],
  },
  {
    id: 9, name: "The Unmaking Star",
    chapters: [
      {
        title: "Eternity's End",
        summary: "At the edge of existence, every ally stands with you while Nihrym wakes. Mirelle's light, Ysolde's tide, Sylas's oath, and Corin's company hold the dark.",
        beats: [
          "Eternity's End is a plain of grey starlight at the edge of all things.",
          "Nihrym wakes like a hole in the sky and speaks with the voices of dead worlds.",
          "Corin's army, Ysolde's tide, and Sylas's blades hold the outer ring.",
          "You raise the Dawnheart and the Dawnblade as one light."
        ],
      },
      {
        title: "The Unmaking Star",
        summary: "Nihrym tries to unmake Aurelith XVI: Echoes of the Astral Tide and every star you love. You end the war, seal the dark, and begin a new dawn as the Starward Legend.",
        beats: [
          "Nihrym unfolds into a storm that eats color and sound.",
          "You speak the First Warden's word and the Dawnheart blazes.",
          "The Dawnblade cuts through the Unmaking Star, and the night breaks.",
          "Dawn returns to Aurelith XVI: Echoes of the Astral Tide. You are the Starward Legend."
        ],
      },
    ],
  },
];

const TITLES = {
  3: "Star-Touched",
  7: "Starfall Witness",
  15: "Ironbane",
  21: "Skyfire Bearer",
  30: "Serpentbreaker",
  39: "Shadowbane",
  45: "Voidwarden",
  48: "Astral Guardian",
  51: "Abyssal Light",
  53: "Starward Legend",
};

function stepReward(n, idx) {
  return {
    gold: 600 + n * 90 + idx * 150,
    exp: 400 + n * 70 + idx * 100,
    jade: 2 + Math.floor(n / 3) + (idx === 3 ? 1 : 0),
    gems: (idx === 3 || n % 5 === 0) ? 1 : 0,
  };
}

function chapterReward(n) {
  return {
    gold: 2500 + n * 300,
    exp: 1500 + n * 180,
    jade: 15 + n * 2,
    gems: 2 + Math.floor(n / 10),
  };
}

function objectiveFor(task, areaName) {
  if (task.type === 'battle') return `Win ${task.count} field battles in ${areaName}.`;
  if (task.type === 'quest') return `Complete ${task.count} normal quest${task.count > 1 ? 's' : ''}.`;
  if (task.type === 'fate') return `Clear a FATE in ${areaName}.`;
  if (task.type === 'boss') return `Strike the area boss of ${areaName}.`;
  return 'Continue the story.';
}

const CHAPTERS = [];
for (const arc of ARCS) {
  for (let i = 0; i < arc.chapters.length; i++) {
    const raw = arc.chapters[i];
    const n = CHAPTERS.length + 1;
    const areaId = Math.min(18, Math.floor((n - 1) / 3) + 1);
    const areaName = AREA_NAMES[areaId - 1];
    const isArcFinale = i === arc.chapters.length - 1;
    const tasks = [
      { type: 'battle', count: 3 + Math.floor((n - 1) / 8) },
      { type: 'quest', count: 1 + (n >= 27 ? 1 : 0) + (n >= 48 ? 1 : 0) },
      {
        type: (n >= 6 && (n % 3 === 0 || n % 5 === 0)) ? 'fate' : 'battle',
        count: (n >= 6 && (n % 3 === 0 || n % 5 === 0)) ? 1 : 5 + Math.floor(n / 6),
      },
      isArcFinale
        ? { type: 'boss', count: 1 }
        : { type: (n >= 6 && (n % 4 === 0 || n % 7 === 0)) ? 'fate' : 'battle', count: (n >= 6 && (n % 4 === 0 || n % 7 === 0)) ? 1 : 6 + Math.floor(n / 5) },
    ];
    const steps = tasks.map((task, idx) => ({
      index: idx,
      type: task.type,
      count: task.count,
      areaId: task.type === 'quest' ? 0 : areaId,
      areaName: task.type === 'quest' ? '' : areaName,
      objective: objectiveFor(task, areaName),
      beat: raw.beats[idx] || '',
      reward: stepReward(n, idx),
    }));
    CHAPTERS.push({
      number: n,
      arcId: arc.id,
      arc: arc.name,
      title: raw.title,
      summary: raw.summary,
      areaId,
      areaName,
      steps,
      chapterReward: chapterReward(n),
      titleReward: TITLES[n] || null,
      isArcFinale,
    });
  }
}

const ARC_LIST = ARCS.map((arc, idx) => {
  const first = CHAPTERS.find(c => c.arcId === arc.id).number;
  const last = [...CHAPTERS].reverse().find(c => c.arcId === arc.id).number;
  return { id: arc.id, name: arc.name, first, last };
});

function chapterAt(n) {
  n = Math.floor(Number(n) || 0);
  if (n < 1 || n > CHAPTERS.length) return null;
  return CHAPTERS[n - 1];
}

module.exports = { TOTAL, RELEASE_MS, ARCS: ARC_LIST, CHAPTERS, TITLES, chapterAt };
