# Mezzaterra

A Svelte web application with a distinctive visual identity.

## Development

```sh
pnpm install
pnpm dev
```

## Building

```sh
pnpm build
pnpm preview
```

## Base de données

Les migrations sont dans `supabase/migrations/` et sont toutes appliquées en production : le code
suppose leurs tables et colonnes présentes. `20261016120000_public_experience.sql` active les
inscriptions en ligne, les notes et demandes « J'en veux » du mode live, la disponibilité publique
des vins et la désinscription.

`20261023120000_tasting_private.sql` ajoute `tasting.is_private` : une dégustation privée (chez un
client, en externe) n'apparaît pas dans les listes publiques et refuse les inscriptions en ligne ; sa
page et son mode live restent accessibles par lien.

`20261024120000_wine_vintage_discontinued.sql` ajoute `wine_vintage.discontinued_at` : un millésime
« plus jamais disponible » disparaît du site public (catalogue, domaine, fiche en 404), est grisé dans
la gestion et n'est plus proposé au réassort ni dans les commandes fournisseur et dégustations.

`20261024130000_sales_stock_transactions.sql` fait passer les écritures liées par des fonctions SQL
transactionnelles : ventes et commandes avec leurs lignes (`save_sale`, `save_order`), changements de
statut avec leurs mouvements de stock (`set_sale_status`, `set_transport_status`), numéro de facture
atomique et continu (`assign_invoice_number`), réassort, rattachement des commandes à un transport et
enregistrement d'une dégustation. Le total d'une commande est tenu par un trigger sur ses lignes. Le
code de l'admin appelle ces fonctions (migration appliquée en production le 24/10/2026).

`20261024140000_wine_vintage_reuse_image.sql` donne aux millésimes sans image celle d'un autre
millésime du même vin (le plus proche, de préférence plus ancien).

`20261024150000_wine_vintage_images_storage.sql` fait pointer les images Filomusi Guelfi vers notre
storage. Toutes les images des vins sont dans le bucket public `wines` : PNG détouré sur fond
transparent, 1000 × 2000 px, bouteille d'environ 1 800 px de haut, centrée, pied à ~110 px du bas.

`20261024170000_create_wine_vintage.sql` crée un millésime en reprenant, au choix, les cépages et les
notes de dégustation d'un autre millésime du même vin (fonction `create_wine_vintage`, en une
transaction). Le formulaire « Nouveau millésime » propose de reprendre image, cépages et notes du
millésime le plus récent (ou d'un autre, ou rien) ; les accords mets-vins sont rattachés au vin, donc communs
à tous ses millésimes. À appliquer avant de déployer le code : la création d'un millésime appelle
cette fonction.

`20261024180000_wine_vintage_reuse_grapes_notes.sql` donne aux millésimes sans cépages, ou sans notes
de dégustation, ceux du millésime plus ancien le plus proche du même vin qui en a (jamais depuis un
millésime plus récent). Un millésime qui a déjà au moins un cépage, ou au moins une note, n'est pas
touché.

`20261030120000_product_kind.sql` ouvre le catalogue à l'huile d'olive. Les tables gardent leur nom
(`wine` = produit, `wine_vintage` = millésime ou lot, `grape` = cépage ou variété d'olive,
`wine_type` = robe ou fruité) ; `wine`, `wine_type`, `appelation` et `grape` reçoivent une colonne
`kind` (`wine` ou `olive_oil`, domaine SQL `product_kind`, `wine` par défaut pour l'existant). Des
triggers refusent un produit dont le type, l'appellation ou les cépages sont d'un autre `kind`, et le
changement de `kind` d'une ligne déjà utilisée. Elle crée aussi les fruités (léger, moyen, intense),
le label DOP, les trois DOP oléicoles des Abruzzes et les principales variétés d'olives. Année de
récolte et appellation restent facultatives. Chaque lot reçoit enfin son contenant
(`wine_vintage.volume_ml`, 750 pour l'existant) : 50 cl, 1 L et 5 L d'une même huile, ou le magnum
d'un vin, sont des lots distincts, chacun avec son prix d'achat, son prix de vente (dégressif au
besoin) et son stock ; `create_wine_vintage` le reprend. Le site regroupe les contenants d'un même
produit et d'une même année sur une carte (« dès … ») et propose de passer de l'un à l'autre sur la
fiche. Un seul lot par produit, année (ou mise en bouteille sans année) et contenant (index uniques).
Les triggers de cohérence sont SECURITY DEFINER et verrouillent en partage les lignes qu'ils lisent
(sûrs en concurrence). Enfin, `sale_item.vat_rate` fige la TVA de chaque ligne à son enregistrement
(`product_kind_vat_rate` : huile 6 %, vin et dégustation 21 %, existant à 21 %). Mezzaterra étant en
franchise de TVA, ce taux n'est plus lu ni affiché (voir AGENTS.md, « TVA »). À appliquer avant de
déployer le code, qui lit `kind` et `volume_ml`.

`20261030130000_sale_item_discount_check.sql` refuse une remise de ligne négative, au-delà de 100 % ou
supérieure au montant de la ligne (`NOT VALID` : nouvelles lignes seulement). La page Ventes le vérifie
aussi avec un message clair, et le total d'une ligne n'est jamais négatif.

`20261031120000_registrations_participants_contact.sql` simplifie ce qui arrive du site. Une
réservation en ligne confirmée devient aussitôt un participant (client retrouvé par email, sinon créé) ;
retirer un participant annule sa réservation. Les places d'une dégustation comptent tous les
participants, ceux ajoutés à la main compris (`tasting_seats_taken`) : le site passe en liste d'attente
une fois la capacité atteinte. Les messages
du formulaire de contact sont enregistrés (`contact_message`) par `/api/contact` avec la clé
`SUPABASE_SERVICE_ROLE_KEY` (variable serveur à définir sur Vercel ; sans elle, email seulement) et
s'affichent dans Demandes. À appliquer avant de déployer le code, qui lit `contact_message`.

`20261031140000_tasting_seats_per_participant.sql` affine les places : un participant compte les places
de ses réservations en ligne confirmées, sinon `tasting_customer.seats` (1 ajouté à la main, 0 rattaché
par un « J'en veux » pendant la soirée). Une réservation retrouve aussi un participant ajouté à la main
sans email (seul de ce nom dans la dégustation), sans modifier ses coordonnées, et remplace sa place au
lieu de s'y ajouter dans le contrôle de capacité. Un admin peut rétablir une réservation annulée. La
migration rattache les réservations confirmées des dégustations à venir (une erreur n'arrête pas la
migration) et annule celles dont le participant avait été retiré.

`20261031180000_winery_instagram.sql` ajoute `winery.instagram` : le compte Instagram d'un domaine
(saisi « @compte » ou en lien de profil, enregistré sans « @ » et en minuscules), affiché sur sa page
publique et, comme son site, dans « Du même domaine » des fiches produits. À appliquer avant de
déployer le code : la page Domaines de la gestion envoie toujours `instagram`, et tout enregistrement
d'un domaine échouerait sans la colonne.

`20261031190000_winery_hidden.sql` ajoute `winery.hidden` : un domaine masqué (pas encore annoncé)
n'est plus listé sur le site public, ses produits non plus (carte et liste de l'accueil, autres
domaines, catalogue, lien « Nos huiles »). Comme une dégustation privée, sa page et celles de ses
produits restent accessibles par lien (dégustations, QR des fiches de table). Masque
Donato Di Tommaso Vignaiolo. À appliquer avant de déployer le code, qui lit et enregistre
`winery.hidden`.

`20261031200000_live_preorder.sql` simplifie le « J'en veux » du mode dégustation : chaque ajout
enregistre une pré-commande (`live_preorder`, une par téléphone et par dégustation, sans nom ni contact
obligatoires) via la fonction `save_live_preorder`, et l'animateur la voit dans Piloter. L'invité
l'ajuste depuis son récap puis la confirme (prénom et email ou téléphone) : elle devient une demande
`wish_request` comme avant, que l'admin transforme en vente. À appliquer avant de déployer le code :
la page live appelle `save_live_preorder`. L'insertion publique directe dans `wish_request` (ancien
code) reste permise jusqu'à une migration de suivi, après le déploiement. Depuis, sur chaque produit
l'invité ne met plus qu'un favori (gardé sur son téléphone) : la pré-commande, et donc ce que
l'animateur voit dans Piloter, naît quand il choisit des quantités dans le récap.

`20261101120000_rename_products.sql` renomme une fois pour toutes le modèle « vin » en modèle
« produit » : `wine` → `product`, `wine_vintage` → `lot`, `grape` → `variety`, `winery` →
`producer`, `wine_type` → `product_type`, `wine_pairing` → `product_pairing`, `wine_vintage_grape` →
`lot_variety`, `appelation` → `appellation`, `tasting_wine_vintage` → `tasting_lot`, avec leurs
colonnes (`wine_vintage_id` → `lot_id`, `winery_id` → `producer_id`…), la vue `inventory` et les
fonctions (`create_lot`, `public_lot_availability`, clés `lot_id` des lignes JSON de `save_sale`,
`save_order`, `save_live_preorder`…). Les migrations plus anciennes ci-dessus gardent les noms de
leur époque. La valeur `'wine'` de `kind` et le bucket `wines` ne changent pas ; le JSON des demandes et
pré-commandes déjà enregistrées passe de `wine_vintage_id` à `lot_id`. À appliquer au moment même du
déploiement du code : l'ancien code ne marche pas sur le nouveau schéma, ni l'inverse. Script
inverse : `supabase/rollback/20261101120000_rename_products_down.sql`.

Transition : pendant la bascule, une fonction `legacy_lot_items` lisait l'ancienne clé `wine_vintage_id`
envoyée par un onglet resté ouvert. `20261101130000_drop_rename_transition.sql` la retire (aucun
déploiement de code nécessaire) : `save_sale`, `save_order` et `save_live_preorder` exigent désormais la
clé `lot_id` sur chaque ligne, et une page d'une ancienne version reçoit « rechargez-la » au lieu
d'enregistrer des lignes sans lot. Le script inverse retire les deux versions de l'historique ; pour
rebasculer ensuite, appliquer 20261101120000 seule (`supabase migration up`), puis 20261101130000 une fois
les onglets rechargés.

`20261102120000_tasting_customer_seats_edit.sql` ajoute à `save_tasting` le paramètre `p_seats`
(places par participant) : dans le formulaire d'une dégustation, un participant ajouté à la main peut
venir accompagné (1 à 10 places). Les places d'une réservation en ligne restent celles de la
réservation. À appliquer avant de déployer le code, qui envoie `p_seats` (l'ancien code marche sur le
nouveau schéma).

`20261107120000_lot_purchase_price_optional.sql` rend `lot.purchase_price` facultatif : vide = prix
inconnu, le lot reste hors marge ; 0 = produit reçu gratuitement. Les prix à 0 (défaut de l'ancienne
colonne) passent à vide. À appliquer avant de déployer le code, qui enregistre un prix vide (l'ancien
code marche sur le nouveau schéma).

`20261107130000_lot_purchase_price_private.sql` cache les prix d'achat aux visiteurs : le rôle `anon`
ne lit plus que les colonnes publiques de `lot` (`LOT_PUBLIC_COLUMNS`, `src/lib/products.ts`), et un
`select("*")` du site sur `lot` échoue. Une nouvelle colonne publique s'ajoute aux deux endroits. **À
appliquer après avoir déployé le code**, qui liste ses colonnes : l'ancien code (`*`) casserait le site.
Le rôle `authenticated` lit tout, pour tout compte connecté, admin ou non : les inscriptions doivent
rester fermées (Supabase > Authentication > « Allow new users to sign up » désactivé), sinon n'importe
qui s'ouvre un compte et lit les prix d'achat. L'écran de connexion de `/manage` n'en crée pas
(`shouldCreateUser: false`). Nouvel admin : l'inviter depuis Supabase (Authentication > Users > Invite),
puis ajouter son identifiant à la table `administrator`. La gestion n'est rendue que dans le navigateur
(`ssr = false`) : côté serveur, sans session, elle lirait la base en `anon`.

`20261107140000_email_subscriber_admin_select.sql` donne aux admins la lecture de `email_subscriber` :
la table n'avait qu'une policy INSERT, et la page Abonnés comme les campagnes lisaient une liste vide.

`20261107150000_email_unsubscribe.sql` fait respecter la désinscription dans toutes les campagnes :
`email_recipient` donne un jeton de désinscription à chaque adresse emailée et garde sa date de
désinscription (`campaign_recipients`, `unsubscribe_token`). `/api/campaign` exclut les désinscrits de
toutes les audiences (abonnés, clients, inscrits) et met un lien `/desinscription?t=…` dans chaque
email ; les anciens liens `?id=` marchent toujours. Laisser son email sur l'accueil annule une
désinscription, une inscription à une dégustation non. À appliquer avant de déployer le code
(l'ancien code marche sur le nouveau schéma).

`20261213120000_sale_online_payment.sql` ouvre le paiement en ligne des ventes (Stripe). Chaque vente
reçoit un jeton aléatoire (`sale.payment_token`) : son lien `/paiement/<jeton>`, donné depuis Ventes
(« Lien de paiement », avec QR et email), montre la commande au client et ouvre un paiement Stripe
Checkout (Bancontact, carte, Apple Pay, Google Pay) au total du moment. Le webhook
`/api/stripe/webhook` appelle `record_stripe_payment` (réservée à `service_role`, idempotente) :
paiement enregistré dans `payment` (référence Stripe unique), vente « Payée » par `set_sale_status`
(stock sorti, facture numérotée, mode de paiement `stripe`), puis alerte email à `CONTACT_TO`. Un
paiement dont le montant ne correspond plus au total, ou sur une vente déjà réglée (facture numérotée)
ou supprimée, ne change pas le statut : il est signalé par l'alerte (renvoyée tant qu'elle n'est pas
partie) et dans le détail de la vente (« Paiements en ligne »), et le lien ne propose plus de payer. Une
vente qui a reçu un paiement ne se supprime plus. `assert_admin()` laisse passer `service_role` (le
serveur), qui contournait déjà la RLS. La table `payment` passe sous RLS (admins seulement). Variables :
`STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `SUPABASE_SERVICE_ROLE_KEY` ; les événements Stripe de
test sont ignorés (la base est celle de la production) sauf `STRIPE_ALLOW_TEST_EVENTS=true` sur une
base de test. À appliquer avant de déployer le code, qui lit `payment_token` (l'ancien code marche sur
le nouveau schéma).

`20261214120000_web_shop.sql` ajoute la boutique en ligne, fermée par défaut. `shop_setting` (une seule
ligne) porte l'interrupteur `enabled`, le jeton d'aperçu, l'adresse de retrait, le prix de livraison, son
seuil de gratuité et les codes postaux livrés, réglés dans Gestion → Boutique en ligne (au départ : 5 €,
offerte dès 100 €, Écaussinnes, Braine-le-Comte et Soignies ; retrait sans adresse publiée). Tant que la boutique est fermée, le site
public est inchangé (« Commander » ouvre le contact) ; le lien d'aperçu (`/apercu-boutique?t=<jeton>`)
l'ouvre pour un seul navigateur (cookie de 30 jours) : les commandes y sont réelles, marquées « aperçu ».
Ouverte, une fiche propose « Ajouter au panier », le panier (localStorage) mène à `/panier`, puis
`/api/order` (CAPTCHA Turnstile, comme le contact) appelle `create_web_order` (prix et stock relus en base, zone de livraison vérifiée,
stock réservé 40 min dans `web_order`, retiré de `public_lot_availability`) et ouvre Stripe Checkout.
Le webhook appelle `complete_web_order` : client trouvé ou créé, vente « En attente » (lignes, ligne
« Livraison », note avec le retrait ou la livraison), paiement enregistré, vente « Payée » (stock sorti, facture
numérotée), alerte email. Stock devenu insuffisant ou montant différent : la vente est créée mais reste
« En attente », signalée par l'alerte et dans le détail de la vente. Une session Stripe expirée libère la
réservation (`expire_web_order`). Sans cette migration, la boutique est lue comme fermée et le reste du
site marche : elle s'applique avant ou après le code, après `20261213120000`.

`20261219120000_web_shop_pay_on_delivery.sql` ajoute le choix du paiement (`shop_setting.online_payment`,
Gestion → Boutique en ligne → Paiement) : en ligne (Stripe, flux ci-dessus) ou à la réception (espèces,
Payconiq, virement), réglage de départ en attendant le compte Stripe. À la réception, `/api/order` n'a pas
besoin de Stripe : `create_web_order` crée la commande « placed » et tout de suite sa vente « En attente »
sans mode de paiement (`create_web_order_sale`, partagée avec `complete_web_order`), le serveur envoie
l'alerte email et le client arrive sur `/commande/<id>`. La vente réserve son stock
(`web_order_reserved`) tant qu'elle est en attente ; on la marque payée à l'encaissement, ou on la
supprime si le client se désiste (la commande passe « Annulée »). Le panier envoie le mode qu'il
affiche : changé entre-temps, la commande est refusée (« rechargez la page »). À appliquer avant de
déployer le code, qui envoie ce mode et lit `online_payment`.

`20261219150000_sale_payment_method.sql` ajoute `set_sale_payment_method` : le mode de paiement se
change dans le détail d'une vente tant qu'elle n'est pas payée (« En attente » ou « Livrée »), une
vente livrée n'étant plus modifiable par `save_sale`. À appliquer avant de déployer le code.

`20261219160000_web_order_note_reception.sql` : la note des ventes de la boutique dit « À payer à la
réception » (et non plus « à la remise », qui se confondait avec la réduction d'une ligne), notes
déjà écrites comprises, sauf sur les ventes facturées. Indépendante du code.

`20261228120000_stock_move_lot_fk.sql` relie `stock_move.lot_id` à `lot` : supprimer un lot qui a des
mouvements de stock est refusé (avant, ils restaient sans lot et comptaient encore dans `inventory`).
Clé `NOT VALID`, sans cascade : les mouvements déjà orphelins ne sont ni effacés ni contrôlés.
Indépendante du code, à appliquer avant de le déployer (il explique le refus en clair).

`20261228121000_sale_payment_method_invoiced.sql` : `set_sale_payment_method` refuse aussi une vente
payée puis livrée (facture déjà numérotée). Indépendante du code, à appliquer avant de le déployer.

`20261228122000_reorder_order_note.sql` : la commande fournisseur créée par un réassort n'a plus de note
(elle s'imprimait sur le bon de commande). Les commandes existantes ne changent pas ; le bon de commande
n'imprime plus cette note. Un réassort ne s'ajoute plus à une ligne de bouteilles offertes (0 €) : il fait
sa propre ligne, à son prix. Indépendante du code, à appliquer avant de le déployer.

Dégustations et soirée en direct (deep review du 28/12/2026), quatre migrations **avant** de déployer le
code, puis deux **après** (`supabase db push` applique tout ce qui est dans le dossier : mettre les deux
dernières de côté le temps du déploiement) :

- `20261228130000_tasting_waitlist_order.sql` (avant) : les places libres vont d'abord à la liste
  d'attente (`tasting_seats_held`, ceux qui tiennent dans les places libres) ; `tasting_availability` les
  retire de `seats_left`, et qui attend déjà reçoit « waitlist ». Confirmer ou « Retirer » dans Piloter.
- `20261228131000_live_order_replace.sql` (avant, obligatoire) : une confirmation de soirée renvoyée avec la
  même clé remplace la demande encore à traiter au lieu d'en créer une seconde ; déjà vendue, seules les
  bouteilles en plus font une nouvelle demande. Pas de commande avant le jour de la dégustation.
- `20261228132000_tasting_live_position_follow.sql` (avant) : programme modifié pendant la soirée,
  `live_position` reste sur le produit servi.
- `20261228133000_tasting_feedback_lot_check.sql` (avant) : une note n'est acceptée que sur un produit de
  la dégustation.
- `20261228135000_tasting_public_columns.sql` (après) : les visiteurs ne lisent plus que les colonnes
  publiques de `tasting` (`TASTING_PUBLIC_COLUMNS`), sans les notes internes ni le lieu. Une nouvelle
  colonne publique s'ajoute aux deux endroits.
- `20261228135500_registration_server_only.sql` (après, une fois `SUPABASE_SERVICE_ROLE_KEY` vérifiée sur
  Vercel) : `register_for_tasting` n'est plus ouverte à la clé publique. Le formulaire passe par
  `/api/registration`, avec le CAPTCHA Turnstile.

`20261228150000_stock_reservations.sql` : toutes les ventes « En attente » réservent leurs bouteilles
(`web_order_reserved`), celles saisies dans la gestion comprises. Le site ne les propose plus ; le formulaire
Ventes et l'assistant les déduisent du stock (`admin_lot_reservations`, admins seulement, sans la vente
qu'on modifie). Le stock physique (`inventory`) et sa valeur ne changent pas. Une commande payée en ligne
dont la réservation court encore passe « Payée » dès que ses bouteilles sont là, même si une vente manuelle
a été saisie entre-temps. À appliquer avant de déployer le code (l'ancien code marche sur le nouveau
schéma ; sans elle, le nouveau ne voit simplement aucune réservation).

`20261228151000_web_order_attempt.sql` : le panier tire un identifiant par tentative de commande
(`web_order.attempt_id`, unique) ; renvoyée après une réponse perdue, elle retrouve sa commande et son
paiement au lieu d'en créer d'autres (une tentative expirée ne se rouvre pas ; un panier sans identifiant
reste accepté). Le panier envoie aussi le total affiché : s'il a changé, `create_web_order` refuse et donne le
nouveau. `payment.alerted_at` : date de l'alerte email d'un paiement ; tant qu'elle manque, le webhook
répond une erreur et Stripe le rejoue (un jour au plus si la vente est bien passée « Payée »). À appliquer avant
de déployer le code, après la précédente (l'ancien code marche sur le nouveau schéma ; sans elle, le nouveau
marche sans ces protections).

Aucun paiement en ligne (boutique ou lien `/paiement`) n'est ouvert s'il ne peut pas être enregistré : clé
Stripe, secret du webhook et clé `service_role` présents, et pas de clé de test hors d'une base de test
(`paymentBlocker`). Gestion → Boutique en ligne affiche alors la raison et
désactive « En ligne » ; si ce mode était déjà choisi, la boutique est montrée comme fermée.

`20261228160000_newsletter_server_only.sql` : `email_subscriber` n'est plus ouverte à la clé publique ;
l'inscription de l'accueil passe par `/api/newsletter`, avec le CAPTCHA Turnstile. À appliquer **après** le
déploiement du code, une fois `SUPABASE_SERVICE_ROLE_KEY` vérifiée sur Vercel.

```sh
supabase link --project-ref wmerreifcpttrhxwmkmn
supabase db push
pnpm update-types
```

## Pages

| Public | |
|---|---|
| `/` | Accueil : le concept Mezzaterra, vin du moment, inscription (sans annonce de dégustation) |
| `/tastings`, `/tastings/[id]` | Dégustations à venir / passées, réservation, ajout à l'agenda |
| `/tastings/[id]/live` | Mode live (thème sombre) : vin servi en direct, notes, favoris ; quantités et commande dans le récap |
| `/vins`, `/vins/[id]` | Catalogue et fiches vin partageables (Open Graph) |
| `/huiles`, `/huiles/[id]` | Idem pour les huiles d'olive ; lien « Nos huiles » dès qu'une huile existe |
| `/domaines/[id]` | Page d'un domaine : présentation, carte, cépages, tous ses vins |
| `/paiement/[jeton]` | Paiement en ligne d'une vente (Stripe), lien envoyé depuis Ventes, non indexée |
| `/panier`, `/commande/[id]` | Boutique en ligne (si ouverte) : panier, coordonnées, retrait ou livraison, paiement Stripe ou à la réception ; confirmation |
| `/conditions-de-vente` | Conditions générales de vente de la boutique |
| `/apercu-boutique?t=…` | Ouvre la boutique fermée pour ce navigateur (lien donné dans Gestion → Boutique en ligne) ; `?fin` la referme |
| `/contact` | Formulaire de contact → Demandes dans la gestion, et email à gianni@mezzaterra.be (Resend), raison préremplie via `?raison=prive\|commande\|degustation\|pro\|autre` (+ `&sujet=…`), CAPTCHA Turnstile |
| `/design-system` | Vitrine du design system (composants, tokens, règles) : référence pour tout nouvel écran, non indexée |

| Gestion | |
|---|---|
| `/manage` | Tableau de bord : CA 12 mois, top produits, stock bas (réassort), stock dormant |
| `/manage/tastings/[id]/live` | Pilotage en direct, QR code, mode projection, demandes, réservations en ligne |
| `/manage/requests` | Messages du formulaire de contact et demandes « J'en veux » (→ ventes « En attente ») |
| `/manage/insights` | Marges, rotation du stock, rentabilité des dégustations |
| `/manage/customers/[id]` | Fiche client : historique, goûts, suggestions |
| `/manage/campaigns` | Invitations et rappels par email (Resend, ou copier / messagerie) |
| `/manage/shop` | Boutique en ligne : interrupteur d'ouverture, lien d'aperçu, paiement (en ligne ou à la réception), retrait et livraison, commandes à traiter et dernières commandes |
| `/manage/assistant` | Assistant IA : installer le serveur MCP dans Claude ou ChatGPT, outils disponibles |
| `/manage/oauth/consent` | Autorisation d'un assistant (Claude, ChatGPT) à agir au nom de l'admin connecté : voir « Serveur MCP » |

⌘K / Ctrl+K ouvre la recherche globale dans la gestion.

## Serveur MCP (gestion à la voix)

`/api/mcp` est un serveur MCP pour les admins : depuis Claude ou ChatGPT, à la voix ou par écrit, on
cherche un produit ou un client, on entre ou sort du stock (dégustation, cadeau, casse, achat…), on
crée un client ou une vente « En attente ». Chaque écriture demande l'identifiant exact donné par une
recherche ; si plusieurs lots ou clients correspondent, l'assistant demande lequel.

- Mode d'emploi pour l'équipe (installation dans Claude et ChatGPT, outils, garde-fous) : page
  `/manage/assistant` de la gestion.
- Outils : définis dans `src/lib/mcp.ts` (description pour l'assistant, résumé et exemple pour la
  page) et implémentés dans `src/lib/server/mcp/tools.ts`.

La connexion passe par le serveur OAuth 2.1 de Supabase Auth (bêta) : l'admin se connecte avec son
compte habituel et autorise l'assistant sur `/manage/oauth/consent`. Le jeton obtenu est un jeton
utilisateur Supabase : les outils passent par la RLS et `is_admin()`, sans clé `service_role`.

Mise en place, une fois, dans le tableau de bord Supabase :

1. Authentication → JWT Keys : passer à des clés de signature asymétriques (ES256), exigées par le
   serveur OAuth (les clés anon et service_role actuelles restent valables).
2. Authentication → OAuth Server : activer, chemin d'autorisation `/manage/oauth/consent`,
   enregistrement dynamique des clients activé (Claude et ChatGPT s'enregistrent seuls). Le domaine
   est la Site URL (Authentication → URL Configuration).
