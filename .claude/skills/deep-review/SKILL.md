---
name: deep-review
description: La grande revue. Cherche les bugs de logique dans le code déjà fusionné dans main (donc en production) depuis la dernière deep review, ceux qu'une revue PR par PR ne voit pas. Stock faux, vente ou facture au mauvais total, paiement Stripe compté deux fois ou jamais, commande de soirée perdue, email envoyé à un désinscrit, données de la gestion visibles d'un visiteur, deux PR qui se cassent l'une l'autre. Un agent par domaine, un second qui essaie de réfuter chaque trouvaille, un rapport classé par gravité, puis, au choix de l'utilisateur, une PR par domaine avec la preuve avant / après. À lancer toutes les 50 PR environ (le rappel de début de session le dit). Utiliser pour une « deep review », une « revue profonde », une « grande revue » ou une revue de « ce qu'on a livré ».
user-invocable: true
argument-hint: "[--days N | --since <date|sha>] [--report-only]"
allowed-tools: Agent, Skill, Read, Grep, Glob, Edit, Write, Bash, AskUserQuestion
---

# Deep review : les bugs de logique de ce qui est livré

`/code-review` et `/simplify` lisent le diff d'une PR. Elles ne vérifient pas
que la logique tient dans les cas que personne n'a essayés, et ne voient jamais
comment deux PR se combinent. Cette skill le fait après coup, sur un bloc de
code déjà dans `main`.

Elle rapporte d'abord et ne corrige que ce que l'utilisateur choisit.

## Interdits, à recopier dans chaque brief

Le `.env` pointe sur la base de **production** : il n'y a pas de base de test.

- Aucune requête vers Supabase, même en lecture, sauf à l'étape 4 si
  l'utilisateur l'a permis ; jamais d'écriture, jamais de `supabase db push`.
- Aucun appel à Stripe, Resend, Turnstile, ni à `/api/*` d'un serveur local ou
  en ligne (il écrirait en production). Pas de `pnpm dev`, pas de navigateur.
- Ne jamais afficher le contenu de `.env`.
- Chasse et vérification ne modifient aucun fichier du dépôt. Un script jetable
  va dans `.context/tmp/`, sans réseau ni `.env`.

## Modèles

Fixés à chaque appel d'`Agent`, pour que le résultat ne dépende pas de la
session : **chasse** (étape 2) en `model: "fable"`, le plus fort, car trouver le
cas que personne n'a essayé est là où il paie, et ces agents sont peu nombreux ;
**vérification et corrections** (étapes 3 et 6) en `model: "opus"`. Sans
`fable` : `opus`, dit en tête du rapport.

## Arguments

- **`--days N`**, **`--since <date|sha>`** : le point de départ.
- Aucun des deux : le tag `deep-review/<AAAA-MM-JJ>` le plus récent
  (`git tag -l 'deep-review/*' --sort=-creatordate`), pour ne jamais relire deux
  fois le même commit. Pas encore de tag : le premier commit, donc tout.
- **`--report-only`** : s'arrêter après le rapport.

## 1. La plage et ses domaines

```bash
git fetch origin --tags
git log --first-parent --format='%h %ad %s' --date=short <from>..origin/main
git diff --stat <from>..origin/main -- . ':!pnpm-lock.yaml' ':!static' ':!src/lib/database.types.ts' ':!src/lib/geo' ':!supabase/rollback'
```

Lister les PR de la plage, regarder les PR ouvertes (`gh pr list` : ce qu'elles
corrigent déjà n'est pas signalé), puis ranger les fichiers modifiés par
domaine. `S` = `supabase/migrations/` :

- **Ventes, stock et factures** : `src/routes/manage/{sales,stock,documents}`,
  `src/routes/manage/products/[id]/stock`, `src/lib/{sales,stock,stockDocuments,status,format,paymentMethods,manageData}.ts`,
  `src/lib/pdf/{invoicePdf,lineItemsPdf,stockDocumentsPdf,assets}.ts` ; dans `S`,
  `sales_stock_transactions`, `sale_*`, `lot_purchase_price_*`.
- **Boutique et paiement** : `src/routes/api/{order,stripe}`,
  `src/routes/(site)/{panier,paiement,commande,apercu-boutique,conditions-de-vente}`,
  `src/routes/manage/shop`, `src/lib/cart.svelte.ts`,
  `src/lib/server/{shop,stripe,supabaseAdmin,turnstile}.ts`, `PaymentLinkModal` ;
  dans `S`, `sale_online_payment`, `web_shop*`, `web_order_*`, `sale_payment_method`.
- **Achats, produits et analyses** : `src/routes/manage/{orders,transports,products,insights}`,
  le tableau de bord `src/routes/manage/+page.svelte`, les référentiels
  (`RefCrudPage`, `refCrud.ts`), `src/lib/{analytics,reorder,products,productKinds}.ts`,
  `src/lib/pdf/purchaseOrderPdf.ts`, `ColumnChart` ; dans `S`, `product_kind`,
  `rename_products`, `wine_vintage_*`, `create_wine_vintage`.
- **Dégustations et soirée en direct** : `src/routes/(site)/degustations`,
  `src/routes/manage/{tastings,requests,tasting-flyer}`,
  `src/lib/{live,livePhotos,wishes,storage,tastingFlyer}.ts`, `RegistrationForm`,
  `CaveSheet`, `src/lib/pdf/tableCardsPdf.ts` ; dans `S`, `live_preorder*`,
  `registrations_*`, `tasting_*`, `public_experience`.
- **Clients et emails** : `src/routes/manage/{customers,campaigns,subscribers}`,
  `src/routes/api/{campaign,contact}`, `src/routes/(site)/{contact,desinscription}`,
  `src/lib/{contact,customerDisplay,address}.ts`, `src/lib/server/email.ts`,
  l'inscription de l'accueil ; dans `S`, `merge_customers`, `email_*`.
- **Accès et assistant IA** : `src/hooks.server.ts`, `src/lib/supabase.ts`,
  `src/routes/manage/{+layout.svelte,+layout.ts,oauth,assistant}`,
  `src/routes/api/mcp`, `src/routes/.well-known`, `src/lib/mcp.ts`,
  `src/lib/server/mcp` ; **toutes** les policies, `GRANT`, `REVOKE` et fonctions
  `SECURITY DEFINER` de `S`, quel que soit leur domaine.
- **Site public et socle** : l'accueil, `src/routes/(site)/[kind=kind]`,
  `domaines`, les composants `site/`, `src/lib/publicData.ts`,
  `src/lib/{async,dates,sort,images,download}.ts`, `src/lib/ui/`,
  `CommandPalette`.

Garder 4 à 8 domaines : fusionner un petit avec son voisin, couper celui qui
dépasse environ 200 ko de code. Montrer à l'utilisateur la plage, le nombre de
PR, les domaines et le nombre d'agents en cinq lignes, puis continuer sans
attendre.

## 2. Chasse : un agent par domaine, en parallèle

Tous dans un seul message (`general-purpose`, `model: "fable"`). Chaque brief
donne :

- le domaine, ses fichiers, la plage, ses PR, et où est écrit le comportement
  voulu : `AGENTS.md` (TVA, types de produit, URLs), `README.md` (« Base de
  données », une note par migration), les commentaires en tête des fonctions.
  Une règle écrite là est une décision, jamais un bug ;
- la consigne de lire les fichiers modifiés **en entier**, et ce qui les
  appelle : la plupart de ces bugs vivent où le nouveau code rencontre l'ancien.
  Une fonction SQL redéfinie plusieurs fois : seule la **dernière** version
  compte, après le renommage de `20261101120000_rename_products.sql` ;
- ce qui manque au dépôt : les tables d'origine (`sale`, `customer`,
  `stock_move`, `administrator`…) et leurs policies datent d'avant les
  migrations. Colonnes et fonctions se lisent dans `src/lib/database.types.ts`.
  Une policy ou une contrainte absente du dépôt est « à vérifier en base », pas
  un bug prouvé ;
- les familles de bugs ci-dessous, comme liste de contrôle ;
- les interdits ci-dessus ;
- le livrable : des trouvailles, chacune avec un titre, une gravité,
  `fichier:ligne`, un scénario concret (l'état de départ, ce que fait la
  personne, le mauvais résultat), les lignes qui le prouvent et la PR qui l'a
  introduite. Pas de style, de documentation ni de nommage. « Rien trouvé » est
  une réponse valable.

Ajouter un **agent transversal**, qui ne regarde que les PR qui touchent la même
donnée, le même parcours ou la même règle : deux écritures d'une même ligne
(`save_sale` et `complete_web_order`), un lecteur changé sans son écrivain, une
règle écrite deux fois (TypeScript et SQL) et changée d'un seul côté.

### Familles de bugs

- **Stock faux** : une sortie comptée deux fois ou jamais au passage « Payée » →
  « Livrée » (`set_sale_status`, `stock_move`) ; un transport reçu deux fois ;
  une réservation de la boutique jamais libérée ou libérée trop tôt
  (`web_order_reserved`, `expire_web_order`) ; la vue `inventory`, le site
  (`public_lot_availability`) et la gestion qui ne disent pas le même chiffre.
- **Totaux et factures** : le total de l'écran, de `sale.total_price`, du PDF, du
  lien de paiement et du dashboard qui divergent (remise de ligne, ristourne
  globale, arrondi au centime) ; un numéro de facture sauté, en double ou de la
  mauvaise année (`assign_invoice_number`) ; une vente facturée encore
  modifiable.
- **Paiement** : payé deux fois (double clic, deux onglets, lien rouvert) ; un
  webhook Stripe traité deux fois ou jamais ; une commande obtenue sans payer ;
  un paiement reçu dont personne n'est averti ; prix ou livraison pris du
  navigateur et non de la base.
- **Marge et franchise de TVA** : une TVA affichée ou déduite quelque part ; un
  prix d'achat vide (inconnu, hors marge) pris pour 0 (reçu gratuitement) ; le
  transport compté deux fois dans le coût de revient ; une vente annulée ou en
  attente dans le chiffre d'affaires.
- **Commandes et transports** : le total d'une commande qui ne suit pas ses
  lignes, une commande rattachée à deux transports ou détachée après réception,
  un statut qu'on ne peut plus corriger.
- **Soirée en direct et hors ligne** : une note, un favori ou un panier du
  téléphone écrasé ou jamais renvoyé (`mz-preorder-dirty`, `mz-confirm-key`) ; une
  pré-commande confirmée deux fois ou recréée après confirmation ; le produit
  servi qui recule au retour du réseau ; l'animateur et l'invité qui ne voient pas
  la même chose.
- **Places et inscriptions** : une capacité dépassée par deux réservations
  simultanées, des places comptées deux fois (`participant_seats`), une liste
  d'attente jamais levée, une réservation annulée qui garde sa place.
- **Accès et vie privée** : une policy ou un `GRANT` qui laisse `anon`, ou un
  compte connecté non admin, lire ou écrire ce qu'il ne devrait pas (prix
  d'achat, clients, emails) ; une fonction `SECURITY DEFINER` sans
  `assert_admin()` ; une route qui utilise `SUPABASE_SERVICE_ROLE_KEY` sans
  contrôle ; un identifiant devinable ou public qui suffit à modifier la commande
  d'un autre.
- **Mauvaise personne** : un client rattaché ou fusionné à tort (email ou
  téléphone partagé, `find_or_create_customer`, `merge_customers`), l'assistant
  IA qui choisit un lot ou un client ambigu au lieu de demander, une écriture
  MCP répétée par un nouvel essai.
- **Emails** : un désinscrit qui reçoit une campagne, un lien de désinscription
  qui ne marche pas, un envoi en double ou à moitié parti sans qu'on le sache, un
  texte du visiteur injecté dans le HTML.
- **Dates** : un jour en UTC au lieu de Bruxelles (`toISOString`, `current_date`
  en SQL au lieu de `brussels_today()`), minuit pendant une soirée, le 31
  décembre pour une facture.
- **Erreurs avalées, réponses en retard** : `error` de Supabase ignoré à côté de
  `data`, une lecture ratée prise pour « rien », la limite de 1000 lignes
  (`fetchAllRows` oublié), une ancienne réponse qui arrive après la nouvelle.
- **Hypothèses périmées** : du code qui suppose encore le vin seul, 75 cl, un
  seul contenant par année, une vente toujours créée à la main, ou un statut
  d'avant la boutique.

### Gravité

- **Haute** : de l'argent ou du stock faux sans que rien ne l'indique ; un numéro
  de facture faux ; une commande ou un paiement perdu, en double ou obtenu sans
  payer ; des données de la gestion ou d'un client visibles ou modifiables par un
  autre ; un email envoyé à quelqu'un qui s'est désinscrit.
- **Moyenne** : un chiffre ou un message faux qui se voit et se rattrape à la
  main ; un écran bloqué jusqu'au rechargement.
- **Basse** : un cas étroit à l'effet léger.

Dire aussi quand un bug **dort** : la boutique fermée ou le paiement Stripe non
branché le rendent inatteignable aujourd'hui. Sa gravité reste celle du jour où
il s'éveille.

## 3. Vérification : essayer de réfuter chaque trouvaille

Fusionner les doublons. Puis un agent neuf par trouvaille (`model: "opus"`, en
parallèle ; celles qui touchent les mêmes fichiers peuvent aller ensemble,
quatre au plus) reçoit la trouvaille et le code, **pas** le raisonnement du
chasseur, avec les interdits, et doit prouver qu'elle est fausse : un garde en
amont, une contrainte ou un trigger, un appelant qui ne passe jamais cette
entrée, une règle voulue d'`AGENTS.md` ou du `README.md`. Il peut lancer un
script jetable (Node lit le TypeScript ; PGlite, dans `.context/tmp/`, exécute
une fonction SQL). Verdicts : `CONFIRMÉ`, `PLAUSIBLE` (ne peut pas être écarté :
dire ce qui trancherait), `RÉFUTÉ` (une ligne sur le pourquoi).

## 4. Est-ce déjà arrivé ?

Seulement si l'utilisateur donne un accès en lecture à la base : compter les
traces des trouvailles hautes et moyennes, avec des `select` uniquement. Des
nombres, jamais un nom, un email ni un contenu. Sans accès : « non compté ».

## 5. Le rapport

Dans `.context/deep-review/<AAAA-MM-JJ>.md` et dans la conversation, en
français : la plage, les PR, les domaines, le modèle de la chasse ; les
trouvailles par gravité (titre, ce qui se passe concrètement, `fichier:ligne`,
verdict, PR, correction proposée, compte) ; les réfutées, une ligne chacune.

Demander ensuite quoi corriger, par défaut tout ce qui est confirmé ou plausible.
Avec `--report-only`, s'arrêter ici, sans tag. Sinon, une fois le choix fait,
marquer la plage comme relue, sur le commit d'`origin/main` où elle s'arrêtait :

```bash
git tag deep-review/<AAAA-MM-JJ> <to> && git push origin deep-review/<AAAA-MM-JJ>
```

## 6. Corriger ce que l'utilisateur a choisi

Une PR par domaine, quatre au plus, après un coup d'œil aux PR ouvertes. Un
agent par PR (`model: "opus"`, `isolation: "worktree"`, une branche depuis
`origin/main`), avec les mêmes interdits, qui :

1. reproduit d'abord le bug. Le projet n'a pas de tests automatiques, et on n'en
   ajoute pas l'outil sans demander : un court script jetable, dont les deux
   sorties, fausse puis juste, vont dans la PR. Pas de reproduction, pas de
   correction, ou la raison sous « Non vérifié » ;
2. corrige, met à jour `README.md` ou `AGENTS.md` si le comportement voulu
   change, relance le script. Une migration est un nouveau fichier, **jamais
   appliquée** par l'agent : la PR dit s'il faut l'appliquer avant ou après le
   code ;
3. suit « Avant de pousser du code » et « Revue de code avant la pull request »
   d'`AGENTS.md` : `/simplify`, `/code-review xhigh` dans les zones qui y sont
   citées, `pnpm check` à zéro erreur et zéro avertissement ;
4. ouvre la PR, en français : « La deep review du <date> a trouvé… », les
   corrections hautes et moyennes d'abord, le reste sous « Aussi corrigé ». Il ne
   la fusionne jamais.

Finir par les liens des PR.
