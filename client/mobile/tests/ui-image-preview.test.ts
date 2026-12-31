import assert from "node:assert/strict"
import test from "node:test"
import type { ClientMessage } from "../src/core/models.ts"
import { buildImagePreviewGallery } from "../src/features/image-preview/image-preview-gallery.ts"
const image=(id:string,seq:number,fileId:string)=>({id,seq,body:{type:"image",fileId}}) as ClientMessage
const card=(id:string,seq:number,files:string[])=>({id,seq,body:{type:"ui",version:1,blocks:files.map(file_id=>({type:"image",file_id,width:100,height:100,alt:file_id}))}}) as ClientMessage
for(const platform of ["Android","iOS"]) {
 test(platform+": gallery locates multiple UI images before adjacent messages",()=>{
  const gallery=buildImagePreviewGallery([image("new",3,"new-file"),card("ui",2,["first","second","third"]),image("old",1,"old-file")])
  assert.deepEqual(gallery.map(v=>v.fileId),["old-file","first","second","third","new-file"])
  const i=gallery.findIndex(v=>v.messageId==="ui" && v.fileId==="second")
  assert.equal(gallery[i-1].fileId,"first");assert.equal(gallery[i+1].fileId,"third")
 })
 test(platform+": paginated overlap deduplicates UI images while retaining both message identities",()=>{
  const gallery=buildImagePreviewGallery([card("ui",20,["a","b"]),card("older",10,["a","c"]),card("ui",20,["a","b"])])
  assert.deepEqual(gallery.map(v=>[v.messageId,v.fileId]),[["older","a"],["older","c"],["ui","a"],["ui","b"]])
  assert.equal(gallery.findIndex(v=>v.messageId==="missing"),-1)
 })
}
