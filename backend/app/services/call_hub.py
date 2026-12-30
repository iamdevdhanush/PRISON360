"""WebRTC signaling hub & live transcript broadcaster keyed by assignment_id."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Set

from fastapi import WebSocket


@dataclass
class CallRoom:
    assignment_id: str
    prisoner_ws: Optional[WebSocket] = None
    visitor_ws: Optional[WebSocket] = None
    monitors: Set[WebSocket] = field(default_factory=set)

    def state_payload(self, session_status: Optional[str] = None) -> Dict[str, Any]:
        prisoner_on = self.prisoner_ws is not None
        visitor_on = self.visitor_ws is not None
        if prisoner_on and visitor_on:
            call_status = "CALL_ACTIVE"
        elif prisoner_on or visitor_on:
            call_status = "WAITING_FOR_PEER"
        else:
            call_status = session_status or "WAITING"
        return {
            "type": "call.state",
            "assignment_id": self.assignment_id,
            "prisoner_connected": prisoner_on,
            "visitor_connected": visitor_on,
            "monitor_count": len(self.monitors),
            "call_status": call_status,
        }


class CallSignalingHub:
    """In-memory WebRTC signaling + live transcript broadcast rooms."""

    def __init__(self) -> None:
        self._rooms: Dict[str, CallRoom] = {}
        self._lock = asyncio.Lock()

    def _get_room(self, assignment_id: str) -> CallRoom:
        room = self._rooms.get(assignment_id)
        if not room:
            room = CallRoom(assignment_id=assignment_id)
            self._rooms[assignment_id] = room
        return room

    async def join(self, assignment_id: str, role: str, ws: WebSocket) -> Dict[str, Any]:
        await ws.accept()
        old_ws: Optional[WebSocket] = None
        async with self._lock:
            room = self._get_room(assignment_id)
            if role == "prisoner":
                old_ws = room.prisoner_ws
                room.prisoner_ws = ws
            elif role == "visitor":
                old_ws = room.visitor_ws
                room.visitor_ws = ws
            else:
                room.monitors.add(ws)
            state = room.state_payload()

        if old_ws is not None and old_ws is not ws:
            try:
                await old_ws.close(code=4009, reason="Replaced by newer connection for this role")
            except Exception:
                pass

        await self.broadcast_all(assignment_id, state)
        if role in ("prisoner", "visitor"):
            await self.relay_to_peer(
                assignment_id,
                sender_role=role,
                payload={"type": "peer.joined", "role": role},
            )
        return state

    async def leave(self, assignment_id: str, role: str, ws: WebSocket) -> bool:
        removed = False
        async with self._lock:
            room = self._rooms.get(assignment_id)
            if not room:
                return False
            if role == "prisoner" and room.prisoner_ws is ws:
                room.prisoner_ws = None
                removed = True
            elif role == "visitor" and room.visitor_ws is ws:
                room.visitor_ws = None
                removed = True
            elif ws in room.monitors:
                room.monitors.discard(ws)
                removed = True
            state = room.state_payload()
            if room.prisoner_ws is None and room.visitor_ws is None and not room.monitors:
                self._rooms.pop(assignment_id, None)

        if removed:
            await self.broadcast_all(assignment_id, state)
            if role in ("prisoner", "visitor"):
                await self.relay_to_peer(
                    assignment_id,
                    sender_role=role,
                    payload={"type": "peer.left", "role": role},
                )
        return removed

    async def relay_to_peer(self, assignment_id: str, sender_role: str, payload: Dict[str, Any]) -> None:
        async with self._lock:
            room = self._rooms.get(assignment_id)
            if not room:
                return
            target = room.visitor_ws if sender_role == "prisoner" else room.prisoner_ws
        if target is None:
            return
        try:
            await target.send_json(payload)
        except Exception:
            await self.leave(assignment_id, "visitor" if sender_role == "prisoner" else "prisoner", target)

    async def broadcast_all(self, assignment_id: str, payload: Dict[str, Any]) -> None:
        async with self._lock:
            room = self._rooms.get(assignment_id)
            if not room:
                return
            targets: List[tuple[str, WebSocket]] = []
            if room.prisoner_ws is not None:
                targets.append(("prisoner", room.prisoner_ws))
            if room.visitor_ws is not None:
                targets.append(("visitor", room.visitor_ws))
            for m in list(room.monitors):
                targets.append(("monitor", m))

        dead: List[tuple[str, WebSocket]] = []
        for role, ws in targets:
            try:
                await ws.send_json(payload)
            except Exception:
                dead.append((role, ws))
        for role, ws in dead:
            await self.leave(assignment_id, role, ws)

    def get_presence(self, assignment_id: str) -> Dict[str, Any]:
        room = self._rooms.get(assignment_id)
        if not room:
            return {
                "prisoner_connected": False,
                "visitor_connected": False,
                "monitor_count": 0,
                "call_status": "WAITING",
            }
        state = room.state_payload()
        return {
            "prisoner_connected": state["prisoner_connected"],
            "visitor_connected": state["visitor_connected"],
            "monitor_count": state["monitor_count"],
            "call_status": state["call_status"],
        }


call_hub = CallSignalingHub()


class BoothKioskHub:
    """Broadcasts active-visit updates to permanent fixed booth terminals keyed by room code."""

    def __init__(self) -> None:
        self._rooms: Dict[str, Set[WebSocket]] = {}
        self._lock = asyncio.Lock()

    @staticmethod
    def _norm(room_code: str) -> str:
        return (room_code or "").strip().lower()

    async def connect(self, room_code: str, ws: WebSocket) -> None:
        await ws.accept()
        key = self._norm(room_code)
        async with self._lock:
            self._rooms.setdefault(key, set()).add(ws)

    async def disconnect(self, room_code: str, ws: WebSocket) -> None:
        key = self._norm(room_code)
        async with self._lock:
            peers = self._rooms.get(key)
            if peers and ws in peers:
                peers.discard(ws)
                if not peers:
                    self._rooms.pop(key, None)

    async def broadcast_refresh(self, room_code: str, reason: str = "assignment_updated") -> None:
        key = self._norm(room_code)
        if not key:
            return
        async with self._lock:
            targets = list(self._rooms.get(key, set()))
        dead: List[WebSocket] = []
        payload = {"type": "booth.refresh", "room_code": room_code, "reason": reason}
        for ws in targets:
            try:
                await ws.send_json(payload)
            except Exception:
                dead.append(ws)
        for ws in dead:
            await self.disconnect(room_code, ws)


booth_hub = BoothKioskHub()
