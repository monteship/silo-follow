// Episode numbers from file names and titles, without a Silo: node test/names.js
var fs=require('fs'),s=fs.readFileSync(__dirname + '/../follow/service.js','utf8');
function grab(a,b){return s.slice(s.indexOf(a),s.indexOf(b));}
eval(grab('// Path without the top folder','// ---- settings (owner only)').replace(/^function (\w+)/gm,'globalThis.$1=function $1'));
var A=require('assert'),e=function(n){var x=episodeOf(n);return x?[x.season,x.first,x.last].join():null;};
[['a/Show.S02E05.1080p.mkv','2,5,5'],['Show.s01e01-e02.mkv','1,1,2'],['Show.S01E05-720p.mkv','1,5,5'],['Show 2x05.mkv','2,5,5'],['[Grp] Show - 05 [1080p].mkv','0,5,5'],['[Grp] Show - 05v2 (x).mkv','0,5,5'],
['05. Name.mkv','0,5,5'],['Show [07][AVC].mkv','0,7,7'],['Серия 3.avi','0,3,3'],['Blade.Runner.2049.1920x1080.mkv',null],['Movie.1080p.x264.mkv',null],['Show.E12.mkv','0,12,12'],['Show_[05]_[AniLibria_TV]_[1080p].mkv','0,5,5'],['Show Season 2 - 12.mkv','0,12,12'],['12 Monkeys S02E03.mkv','2,3,3']]
.forEach(function(t){var g=e(t[0]);A.equal(g, t[1], t[0]);});
[['Серии: 1-9 из 10 (X)','9/10'],['[TV] [13 из 13] [RUS','13/13'],['Серии: 1 из 3 (','1/3'],['Серии: 1-8 из ? (','-'],['Серии: 1-4 (10) (М','4/10'],['Серии: 1-8 (Патрик','-'],['(Сезон 1, серії 1-4 з 8)','4/8'],['Серії 1-12 (24)','12/24'],['1-5 из 190+','-'],['Movie [2026] 7.98 GB','-']]
.forEach(function(t){var x=episodesInTitle(t[0]),g=x?x.have+'/'+x.total:'-';A.equal(g, t[1], t[0]);});
var f=function(l){return l.map(function(p,i){return{id:i+1,path:p};});};
A.deepEqual(sameFiles(f(['a/Show.S01E01.mkv','a/Show.S01E02.mkv','a/x.jpg']), f(['b/Show.S01E01.WEB.mkv','b/Show.S01E02.WEB.mkv','b/Show.S01E03.WEB.mkv','b/x.jpg'])), {'#1':1,'#2':2,'#3':4}, 'renamed files');
A.deepEqual(sameFiles(f(['a/01.mkv']), f(['S01/S01E01.mkv','S02/S02E01.mkv'])), {}, 'ambiguous: no match');
A.equal(countEpisodes(f(['S01E01.mkv','S01E02.mkv','S02E01-E03.mkv','S02E03.srt'])), 3, 'last season only');
console.log('names: all passed');
