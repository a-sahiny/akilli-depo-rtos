/* Rota planlayıcı (A-08 taslağı): yönlü şeritler üzerinde Dijkstra, dizi tabanlı O(V²). Saf, ctrl'un içinden çağrılır. */
#ifndef PLANNER_H
#define PLANNER_H

#include "world.h"

typedef struct
{
    uint8_t n;                          // düğüm sayısı (node[0] = başlangıç)
    uint8_t node[ROUTE_MAX];
    uint32_t cost;                      // ağırlıklı maliyet (px × katsayı)
} Route;

/* from → to rotası; ex: kullanılmayacak kaynaklar (şerit ya da kutu). Bulunursa 1, yoksa 0. */
int planner_route(const World *w, uint8_t robot, uint8_t from, uint8_t to, const uint8_t *ex, uint8_t n_ex, Route *out);
uint32_t route_len(const uint8_t *node, uint8_t n);  // düğüm dizisinin uzunluğu (px)

#endif
